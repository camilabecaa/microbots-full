process.env.NODE_ENV = 'test';

import test from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import nock from 'nock';

import app from '../src/server.js';

nock.disableNetConnect();
nock.enableNetConnect('127.0.0.1');

const SHOP_DOMAIN = 'test-shop.myshopify.com';
const GRAPHQL_PATH = '/admin/api/2024-07/graphql.json';

const mockShopifyShopQuery = () => {
  return nock(`https://${SHOP_DOMAIN}`)
    .post(GRAPHQL_PATH, (body) => typeof body?.query === 'string' && body.query.includes('shop'))
    .reply(200, {
      data: {
        shop: {
          name: 'Loja de Teste',
          myshopifyDomain: SHOP_DOMAIN,
          primaryDomain: {
            url: `https://${SHOP_DOMAIN}`
          }
        }
      }
    });
};

const mockCollectionCreate = () => {
  return nock(`https://${SHOP_DOMAIN}`)
    .post(GRAPHQL_PATH, (body) => typeof body?.query === 'string' && body.query.includes('collectionCreate'))
    .reply(200, {
      data: {
        collectionCreate: {
          collection: {
            id: 'gid://shopify/Collection/1',
            title: 'Coleção Teste',
            handle: 'colecao-teste'
          },
          userErrors: []
        }
      }
    });
};

const mockProductCreate = () => {
  return nock(`https://${SHOP_DOMAIN}`)
    .post(GRAPHQL_PATH, (body) => typeof body?.query === 'string' && body.query.includes('productCreate'))
    .reply(200, {
      data: {
        productCreate: {
          product: {
            id: 'gid://shopify/Product/1',
            title: 'Produto Capturado',
            handle: 'produto-capturado'
          },
          userErrors: []
        }
      }
    });
};

test.afterEach(() => {
  nock.cleanAll();
});

test.after(() => {
  nock.enableNetConnect();
});

test('full integration flow: connect, capture static page, send product', async () => {
  mockShopifyShopQuery();

  const agent = request.agent(app);

  const connectResponse = await agent.post('/api/connect').send({
    domain: SHOP_DOMAIN,
    apiKey: 'key',
    secretKey: 'secret',
    accessToken: 'token'
  });

  assert.equal(connectResponse.status, 200, 'connect should succeed');
  assert.equal(connectResponse.body?.shop?.name, 'Loja de Teste');

  nock('https://static.example.com')
    .get('/products')
    .reply(
      200,
      `<!DOCTYPE html>
        <html>
          <body>
            <div class="product-card">
              <h2 class="product-title">Produto Capturado</h2>
              <span class="price">R$ 19,99</span>
              <img src="https://static.example.com/images/produto.jpg" />
              <p class="product-description">Descrição do produto capturado.</p>
            </div>
          </body>
        </html>`
    );

  const captureResponse = await agent.post('/api/capture').send({
    url: 'https://static.example.com/products'
  });

  assert.equal(captureResponse.status, 200, 'capture should succeed');
  assert.equal(captureResponse.body.platform, 'generic');
  assert.equal(captureResponse.body.source, 'cheerio');
  assert.ok(Array.isArray(captureResponse.body.products));
  assert.equal(captureResponse.body.products.length, 1);

  const [capturedProduct] = captureResponse.body.products;
  assert.equal(capturedProduct.title, 'Produto Capturado');
  assert.equal(capturedProduct.image, 'https://static.example.com/images/produto.jpg');

  mockCollectionCreate();
  mockProductCreate();

  const sendResponse = await agent.post('/api/send-shopify').send({
    products: [
      {
        ...capturedProduct,
        uid: 'produto-uid'
      }
    ],
    collectionName: 'Coleção Teste',
    tags: 'novo,importado',
    vendor: 'Fabricante Teste'
  });

  assert.equal(sendResponse.status, 200, 'send should succeed');
  assert.ok(Array.isArray(sendResponse.body.results));
  assert.equal(sendResponse.body.results.length, 1);
  assert.equal(sendResponse.body.results[0].uid, 'produto-uid');
  assert.equal(sendResponse.body.results[0].success, true);
});

test('logout clears the persisted session', async () => {
  mockShopifyShopQuery();

  const agent = request.agent(app);

  const connectResponse = await agent.post('/api/connect').send({
    domain: SHOP_DOMAIN,
    apiKey: 'key',
    secretKey: 'secret',
    accessToken: 'token'
  });

  assert.equal(connectResponse.status, 200);

  const logoutResponse = await agent.post('/api/logout');
  assert.equal(logoutResponse.status, 200);
  assert.equal(logoutResponse.body.message, 'Sessão encerrada com sucesso.');

  const statusResponse = await agent.get('/api/status');
  assert.equal(statusResponse.status, 200);
  assert.equal(statusResponse.body.connected, false);
});
