import express from 'express';
import session from 'express-session';
import cors from 'cors';
import axios from 'axios';
import cheerio from 'cheerio';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { chromium } from 'playwright';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors({
  origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  credentials: true
}));
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());
app.use(
  session({
    name: 'microbots.sid',
    secret: process.env.SESSION_SECRET || 'microbots-full-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      secure: false,
      maxAge: 1000 * 60 * 60 * 12
    }
  })
);

const withShopifySession = (handler) => async (req, res) => {
  if (!req.session.shopify) {
    return res.status(401).json({ message: 'Nenhuma loja conectada.' });
  }
  try {
    await handler(req, res);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Erro interno do servidor.', details: error.message });
  }
};

app.get('/api/status', (req, res) => {
  const sessionData = req.session.shopify;
  res.json({
    connected: Boolean(sessionData),
    shop: sessionData ? {
      name: sessionData.name,
      domain: sessionData.domain,
      primaryDomain: sessionData.primaryDomain
    } : null
  });
});

app.post('/api/connect', async (req, res) => {
  const { domain, apiKey, secretKey, accessToken } = req.body;

  if (!domain || !apiKey || !secretKey || !accessToken) {
    return res.status(400).json({ message: 'Todos os campos são obrigatórios.' });
  }

  const shopDomain = domain.replace(/^https?:\/\//, '').replace(/\/$/, '');

  try {
    const response = await axios({
      method: 'post',
      url: `https://${shopDomain}/admin/api/2024-07/graphql.json`,
      headers: {
        'X-Shopify-Access-Token': accessToken,
        'Content-Type': 'application/json'
      },
      data: {
        query: `#graphql\n        {\n          shop {\n            name\n            myshopifyDomain\n            primaryDomain {\n              url\n            }\n          }\n        }`
      }
    });

    const shopData = response?.data?.data?.shop;

    if (!shopData) {
      throw new Error('Não foi possível validar a loja. Verifique as credenciais.');
    }

    req.session.shopify = {
      domain: shopDomain,
      apiKey,
      secretKey,
      accessToken,
      name: shopData.name,
      primaryDomain: shopData.primaryDomain?.url || shopDomain
    };

    res.json({
      message: 'Loja conectada com sucesso.',
      shop: {
        name: shopData.name,
        domain: shopDomain,
        primaryDomain: shopData.primaryDomain?.url
      }
    });
  } catch (error) {
    console.error('Erro ao conectar Shopify:', error.message);
    const message = error.response?.data?.errors || error.response?.data || error.message;
    res.status(400).json({ message: 'Falha ao conectar com a Shopify.', details: message });
  }
});

app.post('/api/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('microbots.sid');
    res.json({ message: 'Sessão encerrada com sucesso.' });
  });
});

app.post('/api/capture', withShopifySession(async (req, res) => {
  const { url } = req.body;

  if (!url) {
    return res.status(400).json({ message: 'A URL é obrigatória.' });
  }

  const normalizedUrl = url.startsWith('http') ? url : `https://${url}`;

  try {
    const captureResult = await captureHybridProducts(normalizedUrl);

    if (!captureResult.products.length) {
      return res.status(404).json({ message: 'Nenhum produto encontrado na página informada.' });
    }

    res.json({
      products: captureResult.products,
      source: captureResult.usedPlaywright ? 'playwright' : 'cheerio',
      platform: captureResult.platform
    });
  } catch (error) {
    console.error('Erro na captura:', error);
    res.status(500).json({ message: 'Não foi possível capturar os produtos.', details: error.message || String(error) });
  }
}));

app.post('/api/send-shopify', withShopifySession(async (req, res) => {
  const { products, collectionName, tags, vendor } = req.body;

  if (!Array.isArray(products) || products.length === 0) {
    return res.status(400).json({ message: 'Nenhum produto selecionado.' });
  }

  const sessionData = req.session.shopify;
  const accessToken = sessionData.accessToken;
  const shopDomain = sessionData.domain;

  let collectionId = null;

  if (collectionName) {
    collectionId = await ensureCollection({
      shopDomain,
      accessToken,
      name: collectionName
    });
  }

  const globalTags = (tags || '')
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);

  const results = [];

  for (const product of products) {
    const uid = product.uid;
    try {
      const mutationPayload = buildProductInput(product, {
        vendor,
        tags: globalTags,
        collectionId
      });

      const response = await shopifyGraphqlRequest({
        shopDomain,
        accessToken,
        query: `mutation productCreate($input: ProductInput!) {\n          productCreate(input: $input) {\n            product { id title handle }\n            userErrors { field message }\n          }\n        }`,
        variables: { input: mutationPayload }
      });

      const errors = response?.data?.productCreate?.userErrors || [];
      const productData = response?.data?.productCreate?.product;

      if (errors.length > 0) {
        results.push({
          uid,
          title: product.title,
          success: false,
          errors
        });
        continue;
      }

      if (collectionId && productData?.id) {
        await shopifyGraphqlRequest({
          shopDomain,
          accessToken,
          query: `mutation collectionAddProducts($collectionId: ID!, $productIds: [ID!]!) {\n            collectionAddProducts(collectionId: $collectionId, productIds: $productIds) {\n              job { id }\n              userErrors { field message }\n            }\n          }`,
          variables: {
            collectionId,
            productIds: [productData.id]
          }
        });
      }

      results.push({
        uid,
        title: product.title,
        success: true,
        productId: productData?.id
      });
    } catch (error) {
      console.error('Erro ao enviar produto:', error.message);
      results.push({
        uid,
        title: product.title,
        success: false,
        errors: [{ message: error.message }]
      });
    }
  }

  res.json({
    results
  });
}));

async function captureHybridProducts(url) {
  let htmlViaAxios = null;
  let extraction = { products: [], platform: 'generic' };
  let usedPlaywright = false;

  try {
    htmlViaAxios = await fetchHtmlWithAxios(url);
    if (htmlViaAxios) {
      extraction = extractProducts(htmlViaAxios, url);
    }
  } catch (error) {
    console.warn('Falha ao capturar conteúdo com Axios:', error.message);
  }

  if (shouldUsePlaywright(extraction, htmlViaAxios)) {
    const htmlViaPlaywright = await fetchHtmlWithPlaywright(url);
    usedPlaywright = true;
    extraction = extractProducts(htmlViaPlaywright, url);
  }

  return { ...extraction, usedPlaywright };
}

async function fetchHtmlWithAxios(url) {
  const { data } = await axios.get(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
    },
    timeout: 20000
  });
  return data;
}

async function fetchHtmlWithPlaywright(url) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
    await page.waitForTimeout(1000);
    return await page.content();
  } finally {
    await browser.close();
  }
}

function extractProducts(htmlContent, baseUrl) {
  if (!htmlContent) {
    return { products: [], platform: 'generic' };
  }

  const $ = cheerio.load(htmlContent);
  const platform = detectPlatform($, htmlContent);
  const accumulator = createAccumulator(baseUrl);

  extractFromJsonLd($, accumulator);
  extractFromScriptJson($, accumulator);
  extractFromNextData(htmlContent, accumulator);
  extractFromInlineStates(htmlContent, accumulator);
  extractFromSelectors($, accumulator);
  extractFromWooSelectors($, accumulator);
  extractFromElementorSelectors($, accumulator);

  const products = accumulator.values().slice(0, 100);

  return { products, platform };
}

function shouldUsePlaywright(extraction, htmlContent) {
  if (!htmlContent) {
    return true;
  }

  if (!extraction.products.length) {
    return true;
  }

  const dynamicIndicators = [
    /__NEXT_DATA__/i,
    /window\.__NUXT__/i,
    /window\.__APOLLO_STATE__/i,
    /window\.__PRELOADED_STATE__/i,
    /window\.__STATE__/i,
    /data-client-rendered/i,
    /id="__NEXT"/i,
    /vtexjs/i
  ];

  if (['vtex', 'react'].includes(extraction.platform)) {
    return true;
  }

  return dynamicIndicators.some((pattern) => pattern.test(htmlContent));
}

function detectPlatform($, htmlContent) {
  const bodyClass = ($('body').attr('class') || '').toLowerCase();
  const lowerHtml = (htmlContent || '').toLowerCase();

  if (lowerHtml.includes('myshopify') || lowerHtml.includes('shopify') || $('meta[name="shopify-digital-wallet"]').length) {
    return 'shopify';
  }

  if (bodyClass.includes('woocommerce') || lowerHtml.includes('woocommerce')) {
    return 'woocommerce';
  }

  if (lowerHtml.includes('vtex') || lowerHtml.includes('vtexjs')) {
    return 'vtex';
  }

  if (bodyClass.includes('elementor') || $('.elementor').length > 0) {
    return 'elementor';
  }

  if (lowerHtml.includes('__next_data__') || lowerHtml.includes('data-reactroot') || lowerHtml.includes('reactdom')) {
    return 'react';
  }

  return 'generic';
}

function createAccumulator(baseUrl) {
  const map = new Map();

  const add = (product, source) => {
    if (!product) return;
    const title = (product.title || '').toString().trim();
    const description = (product.description || '').toString().trim();
    const price = (product.price || '').toString().trim();
    const image = normalizeImageUrl(product.image, baseUrl);
    const vendor = product.vendor || '';
    const tagsArray = Array.isArray(product.tags)
      ? product.tags
          .map((tag) => (typeof tag === 'string' ? tag.trim() : tag?.name || tag?.value || ''))
          .filter(Boolean)
      : typeof product.tags === 'string'
      ? product.tags.split(',').map((tag) => tag.trim()).filter(Boolean)
      : [];

    if (!title && !description) return;

    const key = `${title}|${price}|${image}`;
    if (!map.has(key)) {
      map.set(key, {
        title: title || 'Produto sem título',
        price,
        description,
        image,
        source,
        vendor,
        tags: tagsArray
      });
    }
  };

  return {
    add,
    values: () => Array.from(map.values())
  };
}

function extractFromJsonLd($, accumulator) {
  $('script[type="application/ld+json"]').each((_, element) => {
    const content = $(element).contents().text();
    if (!content) return;
    try {
      const data = JSON.parse(content);
      const items = Array.isArray(data) ? data : [data];
      items
        .filter((item) => item['@type'] === 'Product')
        .forEach((item) => {
          accumulator.add(
            {
              title: item.name,
              description: item.description,
              price: extractPrice(item.offers),
              image: item.image,
              vendor: item.brand?.name || item.brand,
              tags: item.category ? [item.category] : []
            },
            'ld+json'
          );
        });
    } catch (error) {
      // ignore invalid json
    }
  });
}

function extractFromScriptJson($, accumulator) {
  $('script[type="application/json"]').each((_, element) => {
    const content = $(element).contents().text();
    if (!content) return;
    const parsed = tryParseJSON(content);
    if (!parsed) return;
    collectProductsFromObject(parsed, accumulator, 'structured-json');
  });
}

function extractFromNextData(htmlContent, accumulator) {
  const match = htmlContent.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) return;
  const parsed = tryParseJSON(match[1]);
  if (!parsed) return;
  collectProductsFromObject(parsed, accumulator, 'next-data');
}

function extractFromInlineStates(htmlContent, accumulator) {
  const patterns = [
    /window\.__PRELOADED_STATE__\s*=\s*(\{[\s\S]*?\});/i,
    /window\.__STATE__\s*=\s*(\{[\s\S]*?\});/i,
    /window\.__NUXT__\s*=\s*(\{[\s\S]*?\});/i,
    /window\.__APOLLO_STATE__\s*=\s*(\{[\s\S]*?\});/i,
    /window\.__NEXT_DATA__\s*=\s*(\{[\s\S]*?\});/i,
    /var\s+__NEXT_DATA__\s*=\s*(\{[\s\S]*?\});/i
  ];

  patterns.forEach((pattern) => {
    const match = pattern.exec(htmlContent);
    if (match && match[1]) {
      const parsed = tryParseJSON(sanitizeJsonString(match[1]));
      if (parsed) {
        collectProductsFromObject(parsed, accumulator, 'inline-state');
      }
    }
  });
}

function extractFromSelectors($, accumulator) {
  const selectors = [
    '.product',
    '.product-item',
    '.product-card',
    '.collection-product',
    '.grid__item',
    '[data-product-id]',
    '[data-product]'
  ];

  $(selectors.join(',')).each((index, element) => {
    const $element = $(element);
    const title = $element.find('h1,h2,h3,.product-title,.card-title,.woocommerce-loop-product__title').first().text().trim();
    const price =
      $element
        .find('[data-price],[data-product-price],.price,.product-price,.card-price,.woocommerce-Price-amount,.amount')
        .first()
        .text()
        .trim();
    const description = $element.find('p,.product-description,.card-text,.description').first().text().trim();
    const image =
      $element.find('img').first().attr('data-src') ||
      $element.find('img').first().attr('data-original') ||
      $element.find('img').first().attr('src');

    if (title || price || image) {
      accumulator.add(
        {
          title: title || `Produto ${index + 1}`,
          price: price || '',
          description,
          image
        },
        'selectors'
      );
    }
  });
}

function extractFromWooSelectors($, accumulator) {
  $('.woocommerce ul.products li.product').each((index, element) => {
    const $element = $(element);
    const title = $element.find('.woocommerce-loop-product__title').text().trim();
    const price = $element.find('.price, .woocommerce-Price-amount').first().text().trim();
    const image =
      $element.find('img').attr('data-src') ||
      $element.find('img').attr('data-lazy-src') ||
      $element.find('img').attr('src');
    const description = $element.find('.woocommerce-product-details__short-description').text().trim();

    if (title || price || image) {
      accumulator.add(
        {
          title: title || `WooCommerce ${index + 1}`,
          price,
          description,
          image
        },
        'woocommerce'
      );
    }
  });
}

function extractFromElementorSelectors($, accumulator) {
  $('.elementor-widget, .elementor-widget-container').each((index, element) => {
    const $element = $(element);
    const title = $element.find('.elementor-heading-title, .product-title, h3').first().text().trim();
    const price = $element.find('.price, .elementor-price, .elementor-heading-price').first().text().trim();
    const image = $element.find('img').first().attr('src') || $element.find('img').first().attr('data-src');
    const description = $element.find('p, .elementor-text-editor').first().text().trim();

    if (title && (price || image || description)) {
      accumulator.add(
        {
          title,
          price,
          description,
          image
        },
        'elementor'
      );
    }
  });
}

function collectProductsFromObject(node, accumulator, source, depth = 0, visited = new Set()) {
  if (depth > 8) return;
  if (node === null || node === undefined) return;

  if (typeof node !== 'object') {
    return;
  }

  if (visited.has(node)) return;
  visited.add(node);

  if (Array.isArray(node)) {
    node.forEach((item) => collectProductsFromObject(item, accumulator, source, depth + 1, visited));
    return;
  }

  const title = resolveTitleFromNode(node);
  const description = resolveDescriptionFromNode(node);
  const price = resolvePriceFromNode(node);
  const image = resolveImageFromNode(node);
  const vendor = node.vendor || node.brand?.name || node.brand || node.manufacturer || '';
  const tags = resolveTagsFromNode(node);

  if (title && (image || price || description)) {
    accumulator.add(
      {
        title,
        price,
        description,
        image,
        vendor,
        tags
      },
      source
    );
  }

  Object.values(node).forEach((value) => {
    if (Array.isArray(value)) {
      value.forEach((item) => collectProductsFromObject(item, accumulator, source, depth + 1, visited));
    } else if (value && typeof value === 'object') {
      collectProductsFromObject(value, accumulator, source, depth + 1, visited);
    }
  });
}

function resolveTitleFromNode(node) {
  return (
    (typeof node.title === 'string' && node.title) ||
    (typeof node.name === 'string' && node.name) ||
    (typeof node.productTitle === 'string' && node.productTitle) ||
    (typeof node.headline === 'string' && node.headline) ||
    ''
  ).trim();
}

function resolveDescriptionFromNode(node) {
  const description =
    node.descriptionHtml ||
    node.description_html ||
    node.description ||
    node.body_html ||
    node.bodyHtml ||
    node.seo?.description ||
    node.summary ||
    '';

  return typeof description === 'string' ? description : '';
}

function resolvePriceFromNode(node) {
  if (!node || typeof node !== 'object') {
    if (typeof node === 'number') return node.toFixed(2);
    if (typeof node === 'string') return node;
    return '';
  }

  const directFields = [
    'price',
    'priceAmount',
    'amount',
    'value',
    'minPrice',
    'maxPrice',
    'salePrice',
    'compare_at_price',
    'compareAtPrice',
    'currentPrice',
    'sellingPrice',
    'listPrice'
  ];

  for (const field of directFields) {
    if (field in node && node[field] !== null && node[field] !== undefined) {
      const candidate = resolvePriceFromNode(node[field]);
      if (candidate) {
        const currency = node.currency || node.currencyCode || node.currencySymbol || node.currency_code;
        if (currency && !candidate.includes(currency)) {
          return `${currency} ${candidate}`;
        }
        return candidate;
      }
    }
  }

  if (node.priceV2) {
    const candidate = resolvePriceFromNode(node.priceV2.amount || node.priceV2.value || node.priceV2);
    if (candidate) {
      const currency = node.priceV2.currencyCode;
      return currency && !candidate.includes(currency) ? `${currency} ${candidate}` : candidate;
    }
  }

  if (node.priceRange) {
    const candidate =
      resolvePriceFromNode(node.priceRange.minVariantPrice) ||
      resolvePriceFromNode(node.priceRange.minPrice) ||
      resolvePriceFromNode(node.priceRange.min);
    if (candidate) {
      return candidate;
    }
  }

  if (Array.isArray(node.prices)) {
    for (const item of node.prices) {
      const candidate = resolvePriceFromNode(item);
      if (candidate) return candidate;
    }
  }

  return '';
}

function resolveImageFromNode(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    for (const item of node) {
      const candidate = resolveImageFromNode(item);
      if (candidate) return candidate;
    }
    return '';
  }

  const candidateFields = [
    node.featuredImage,
    node.featured_media,
    node.featured_media?.preview_image,
    node.primary_image,
    node.primaryImage,
    node.image,
    node.images,
    node.media,
    node.thumbnail,
    node.picture,
    node.featured_asset
  ];

  for (const field of candidateFields) {
    const candidate = resolveImageFromNode(field);
    if (candidate) {
      if (typeof candidate === 'object') {
        const src = candidate.url || candidate.src || candidate.originalSrc || candidate.originalUrl;
        if (src) return src;
        continue;
      }
      return candidate;
    }
  }

  if (node.url) return node.url;
  if (node.src) return node.src;
  if (node.originalSrc) return node.originalSrc;

  return '';
}

function resolveTagsFromNode(node) {
  const tags = node.tags || node.tagList || node.productTags || node.categories;

  if (!tags) return [];
  if (Array.isArray(tags)) {
    return tags
      .map((tag) => {
        if (typeof tag === 'string') return tag.trim();
        if (tag && typeof tag === 'object') {
          return tag.name || tag.title || tag.value || '';
        }
        return '';
      })
      .filter(Boolean);
  }

  if (typeof tags === 'string') {
    return tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }

  return [];
}

function sanitizeJsonString(value) {
  return value.trim().replace(/;$/, '');
}

function tryParseJSON(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch (error) {
    return null;
  }
}

function extractPrice(offers) {
  if (!offers) return '';
  const offersArray = Array.isArray(offers) ? offers : [offers];
  const offer = offersArray.find((item) => item && (item.price || item.priceCurrency));
  if (!offer) return '';
  const value = offer.price || offer.priceSpecification?.price || offer.lowPrice || offer.highPrice || '';
  const currency = offer.priceCurrency || offer.priceSpecification?.priceCurrency || offer.priceCurrencyCode || '';
  return [currency, value].filter(Boolean).join(' ').trim();
}

function normalizeImageUrl(image, baseUrl) {
  if (!image) return '';
  if (Array.isArray(image)) {
    return normalizeImageUrl(image[0], baseUrl);
  }
  if (typeof image !== 'string') {
    return '';
  }
  if (image.startsWith('http')) {
    return image;
  }
  if (image.startsWith('//')) {
    return `https:${image}`;
  }
  if (image.startsWith('/')) {
    try {
      const url = new URL(baseUrl);
      return `${url.origin}${image}`;
    } catch (error) {
      return image;
    }
  }
  return image;
}

function buildProductInput(product, { vendor, tags, collectionId }) {
  const cleanedPrice = parseFloat((product.price || '').toString().replace(/[^0-9.,]/g, '').replace(',', '.'));
  const price = Number.isFinite(cleanedPrice) ? cleanedPrice.toFixed(2) : '0.00';

  const productTags = new Set([...(tags || []), ...((product.tags || []).map((tag) => tag.trim()).filter(Boolean))]);

  const input = {
    title: product.title || 'Produto importado',
    bodyHtml: product.description || '',
    vendor: vendor || product.vendor || 'Microbots Import',
    tags: Array.from(productTags),
    images: product.image ? [{ src: product.image }] : [],
    variants: [
      {
        price,
        sku: product.sku || undefined
      }
    ]
  };

  if (collectionId) {
    input.collectionsToJoin = [collectionId];
  }

  return input;
}

async function ensureCollection({ shopDomain, accessToken, name }) {
  try {
    const response = await shopifyGraphqlRequest({
      shopDomain,
      accessToken,
      query: `mutation collectionCreate($input: CollectionInput!) {\n        collectionCreate(input: $input) {\n          collection { id title handle }\n          userErrors { field message }\n        }\n      }`,
      variables: {
        input: {
          title: name,
          ruleSet: {
            appliedDisjunctively: false,
            rules: []
          }
        }
      }
    });

    const collection = response?.data?.collectionCreate?.collection;
    const errors = response?.data?.collectionCreate?.userErrors || [];

    if (collection?.id) {
      return collection.id;
    }

    const duplicateError = errors.find((error) => /already exists/i.test(error.message));
    if (duplicateError) {
      const queryResponse = await shopifyGraphqlRequest({
        shopDomain,
        accessToken,
        query: `query collections($first: Int!, $query: String) {\n          collections(first: $first, query: $query) {\n            edges { node { id title } }\n          }\n        }`,
        variables: {
          first: 1,
          query: `title:${JSON.stringify(name)}`
        }
      });

      const existing = queryResponse?.data?.collections?.edges?.[0]?.node;
      if (existing?.id) {
        return existing.id;
      }
    }
  } catch (error) {
    console.error('Erro ao criar coleção:', error.message);
  }
  return null;
}

async function shopifyGraphqlRequest({ shopDomain, accessToken, query, variables }) {
  const response = await axios({
    method: 'post',
    url: `https://${shopDomain}/admin/api/2024-07/graphql.json`,
    headers: {
      'X-Shopify-Access-Token': accessToken,
      'Content-Type': 'application/json'
    },
    data: {
      query,
      variables
    }
  });

  if (response.data.errors) {
    throw new Error(JSON.stringify(response.data.errors));
  }

  return response.data;
}

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`Microbots-Full backend executando na porta ${PORT}`);
  });
}

export default app;
