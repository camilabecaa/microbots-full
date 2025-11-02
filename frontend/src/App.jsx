import { useCallback, useEffect, useMemo, useState } from 'react';
import axios from 'axios';

const api = axios.create({
  baseURL: '/api',
  withCredentials: true
});

const STORAGE_KEYS = {
  credentials: 'microbots-shopify-credentials',
  shop: 'microbots-shop-info'
};

const defaultConnectionForm = {
  domain: '',
  apiKey: '',
  secretKey: '',
  accessToken: ''
};

const initialProductState = {
  list: [],
  selected: {},
  progress: 0,
  statusMessage: '',
  loading: false
};

const getStoredObject = (key) => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    console.warn('Falha ao ler armazenamento local:', error);
    return null;
  }
};

const setStoredObject = (key, value) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn('Falha ao salvar no armazenamento local:', error);
  }
};

const removeStoredObject = (key) => {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch (error) {
    console.warn('Falha ao limpar armazenamento local:', error);
  }
};

function App() {
  const [connectionForm, setConnectionForm] = useState(() => ({
    ...defaultConnectionForm,
    ...(getStoredObject(STORAGE_KEYS.credentials) || {})
  }));
  const [shopInfo, setShopInfo] = useState(() => getStoredObject(STORAGE_KEYS.shop));
  const [productsState, setProductsState] = useState(initialProductState);
  const [captureUrl, setCaptureUrl] = useState('');
  const [sendOptions, setSendOptions] = useState({
    collectionName: '',
    tags: '',
    vendor: ''
  });
  const [feedback, setFeedback] = useState(null);

  const connected = useMemo(() => Boolean(shopInfo), [shopInfo]);

  useEffect(() => {
    let active = true;
    const storedCredentials = getStoredObject(STORAGE_KEYS.credentials);
    const storedShop = getStoredObject(STORAGE_KEYS.shop);

    if (storedShop) {
      setShopInfo(storedShop);
    }

    const verifySession = async () => {
      try {
        const { data } = await api.get('/status');
        if (!active) return;

        if (data.connected) {
          setShopInfo(data.shop);
          setStoredObject(STORAGE_KEYS.shop, data.shop);
          return;
        }

        if (storedCredentials) {
          try {
            const { data: reconnectData } = await api.post('/connect', storedCredentials);
            if (!active) return;
            setShopInfo(reconnectData.shop);
            setStoredObject(STORAGE_KEYS.shop, reconnectData.shop);
            setFeedback({ type: 'success', message: 'Sessão restaurada com sucesso.' });
          } catch (error) {
            if (!active) return;
            removeStoredObject(STORAGE_KEYS.shop);
            setFeedback({
              type: 'warning',
              message: 'Não foi possível restaurar a sessão automaticamente. Conecte-se novamente.'
            });
          }
        }
      } catch (error) {
        if (!active) return;
        if (storedCredentials) {
          try {
            const { data: reconnectData } = await api.post('/connect', storedCredentials);
            if (!active) return;
            setShopInfo(reconnectData.shop);
            setStoredObject(STORAGE_KEYS.shop, reconnectData.shop);
            setFeedback({ type: 'success', message: 'Sessão restaurada com sucesso.' });
          } catch (connectError) {
            removeStoredObject(STORAGE_KEYS.shop);
          }
        }
      }
    };

    verifySession();

    return () => {
      active = false;
    };
  }, []);

  const handleConnectChange = useCallback((event) => {
    const { name, value } = event.target;
    setConnectionForm((prev) => ({ ...prev, [name]: value }));
  }, []);

  const handleSendOptionsChange = useCallback((event) => {
    const { name, value } = event.target;
    setSendOptions((prev) => ({ ...prev, [name]: value }));
  }, []);

  const handleConnect = useCallback(
    async (event) => {
      event.preventDefault();
      setFeedback(null);
      const payload = {
        ...connectionForm,
        domain: connectionForm.domain.trim()
      };
      try {
        const { data } = await api.post('/connect', payload);
        setShopInfo(data.shop);
        setConnectionForm(payload);
        setStoredObject(STORAGE_KEYS.credentials, payload);
        setStoredObject(STORAGE_KEYS.shop, data.shop);
        setFeedback({ type: 'success', message: data.message });
      } catch (error) {
        const message = error.response?.data?.message || 'Falha ao conectar a loja.';
        setFeedback({ type: 'danger', message });
      }
    },
    [connectionForm]
  );

  const handleLogout = useCallback(async () => {
    setFeedback(null);
    try {
      await api.post('/logout');
      setShopInfo(null);
      setProductsState(initialProductState);
      setCaptureUrl('');
      setSendOptions({ collectionName: '', tags: '', vendor: '' });
      setConnectionForm(defaultConnectionForm);
      removeStoredObject(STORAGE_KEYS.credentials);
      removeStoredObject(STORAGE_KEYS.shop);
    } catch (error) {
      console.error(error);
    }
  }, []);

  const captureProducts = useCallback(
    async (event) => {
      event.preventDefault();
      if (!captureUrl) return;
      setFeedback(null);
      setProductsState((prev) => ({
        ...prev,
        loading: true,
        progress: 15,
        statusMessage: 'Capturando produtos... Aguarde.'
      }));

      try {
        const { data } = await api.post('/capture', { url: captureUrl });
        setProductsState((prev) => ({
          ...prev,
          progress: 60,
          statusMessage: 'Processando dados capturados...'
        }));
        const mappedProducts = data.products.map((product, index) => ({
          ...product,
          uid: `${product.title}-${index}-${Date.now()}`,
          sent: false
        }));
        if (mappedProducts.length === 0) {
          setProductsState({
            list: [],
            selected: {},
            progress: 0,
            statusMessage: 'Capturando 0 produtos... Nenhum item encontrado.',
            loading: false
          });
          setFeedback({ type: 'warning', message: 'Nenhum produto encontrado na URL informada.' });
          return;
        }
        const selection = mappedProducts.reduce((acc, product) => {
          acc[product.uid] = true;
          return acc;
        }, {});
        setProductsState({
          list: mappedProducts,
          selected: selection,
          progress: 100,
          statusMessage: `Capturando ${mappedProducts.length} produtos... Concluído via ${
            data.source === 'playwright' ? 'Playwright' : 'Cheerio'
          }.`,
          loading: false
        });
      } catch (error) {
        const message = error.response?.data?.message || 'Não foi possível capturar os produtos.';
        setProductsState((prev) => ({
          ...prev,
          progress: 0,
          statusMessage: '',
          loading: false
        }));
        setFeedback({ type: 'danger', message });
      }
    },
    [captureUrl]
  );

  const toggleSelect = useCallback((uid) => {
    setProductsState((prev) => ({
      ...prev,
      selected: { ...prev.selected, [uid]: !prev.selected[uid] }
    }));
  }, []);

  const selectAll = useCallback(() => {
    setProductsState((prev) => {
      const selection = {};
      prev.list.forEach((product) => {
        selection[product.uid] = true;
      });
      return { ...prev, selected: selection };
    });
  }, []);

  const deselectAll = useCallback(() => {
    setProductsState((prev) => ({ ...prev, selected: {} }));
  }, []);

  const sendToShopify = useCallback(async () => {
    setFeedback(null);
    const selectedProducts = productsState.list.filter((product) => productsState.selected[product.uid]);
    if (selectedProducts.length === 0) {
      setFeedback({ type: 'warning', message: 'Selecione pelo menos um produto.' });
      return;
    }

    try {
      const { data } = await api.post('/send-shopify', {
        products: selectedProducts,
        ...sendOptions
      });

      setProductsState((prev) => ({
        ...prev,
        list: prev.list.map((product) => {
          const result = data.results.find((item) => item.uid === product.uid);
          return result && result.success ? { ...product, sent: true } : product;
        })
      }));

      const successCount = data.results.filter((item) => item.success).length;
      const failureCount = data.results.length - successCount;
      const messageParts = [];
      if (successCount) {
        messageParts.push(`✅ ${successCount} produto(s) enviado(s) para a Shopify.`);
      }
      if (failureCount) {
        messageParts.push(`⚠️ ${failureCount} produto(s) falharam. Verifique os logs.`);
      }
      setFeedback({ type: failureCount ? 'warning' : 'success', message: messageParts.join(' ') });
    } catch (error) {
      const message = error.response?.data?.message || 'Erro ao enviar produtos para a Shopify.';
      setFeedback({ type: 'danger', message });
    }
  }, [productsState.list, productsState.selected, sendOptions]);

  return (
    <div className="container py-4">
      <header className="d-flex flex-column flex-lg-row align-items-lg-center justify-content-between mb-4">
        <div>
          <h1 className="header-brand display-6 mb-1">Microbots-Full</h1>
          <p className="text-muted mb-0">Sistema completo de importação para Shopify.</p>
        </div>
        <div className="d-flex align-items-center mt-3 mt-lg-0">
          <span
            className="status-indicator"
            style={{ backgroundColor: connected ? '#28a745' : '#dc3545' }}
          ></span>
          <div className="me-3">
            <strong>{connected ? shopInfo?.name : 'Nenhuma loja conectada'}</strong>
            <div className="small text-muted">{connected ? '🟢 Conectado à loja' : '🔴 Desconectado'}</div>
          </div>
          {connected && (
            <button className="btn btn-outline-danger btn-sm" onClick={handleLogout}>
              Sair
            </button>
          )}
        </div>
      </header>

      {feedback && (
        <div className={`alert alert-${feedback.type}`} role="alert">
          {feedback.message}
        </div>
      )}

      <section className="mb-4">
        <div className="card border-0 shadow-sm rounded-4">
          <div className="card-body">
            <h2 className="section-title h5 mb-3">1. Conectar loja Shopify</h2>
            <p className="text-muted">Preencha as credenciais geradas na Shopify Admin em Apps &gt; Desenvolver Apps.</p>
            <p className="text-muted small mb-4">
              Gere as chaves acessando <strong>Configurações &gt; Apps e Canais de vendas &gt; Desenvolver apps</strong>. Crie um app personalizado,
              adicione permissões de <strong>Products</strong> e copie o <strong>API Key</strong>, <strong>Secret Key</strong> e <strong>Access Token</strong>.
            </p>
            <form className="row g-3" onSubmit={handleConnect}>
              <div className="col-md-6">
                <label className="form-label">Domínio da loja</label>
                <input
                  type="text"
                  className="form-control"
                  name="domain"
                  placeholder="minha-loja.myshopify.com"
                  value={connectionForm.domain}
                  onChange={handleConnectChange}
                  required
                />
              </div>
              <div className="col-md-6">
                <label className="form-label">API Key</label>
                <input
                  type="text"
                  className="form-control"
                  name="apiKey"
                  value={connectionForm.apiKey}
                  onChange={handleConnectChange}
                  required
                />
              </div>
              <div className="col-md-6">
                <label className="form-label">Secret Key</label>
                <input
                  type="text"
                  className="form-control"
                  name="secretKey"
                  value={connectionForm.secretKey}
                  onChange={handleConnectChange}
                  required
                />
              </div>
              <div className="col-md-6">
                <label className="form-label">Access Token</label>
                <input
                  type="password"
                  className="form-control"
                  name="accessToken"
                  value={connectionForm.accessToken}
                  onChange={handleConnectChange}
                  required
                />
              </div>
              <div className="col-12 d-flex justify-content-end">
                <button type="submit" className="btn btn-primary px-4">
                  Conectar loja
                </button>
              </div>
            </form>
          </div>
        </div>
      </section>

      <section className="mb-4">
        <div className="card border-0 shadow-sm rounded-4">
          <div className="card-body">
            <h2 className="section-title h5 mb-3">2. Capturar produtos</h2>
            <form className="row g-3 align-items-end" onSubmit={captureProducts}>
              <div className="col-lg-9">
                <label className="form-label">URL do site para captura</label>
                <input
                  type="url"
                  className="form-control"
                  placeholder="https://loja-exemplo.com"
                  value={captureUrl}
                  onChange={(event) => setCaptureUrl(event.target.value)}
                  required
                  disabled={!connected}
                />
              </div>
              <div className="col-lg-3 d-grid">
                <button type="submit" className="btn btn-outline-primary" disabled={!connected || productsState.loading}>
                  {productsState.loading ? 'Capturando...' : 'Capturar produtos'}
                </button>
              </div>
            </form>

            <div className="progress-container mt-4">
              <div className="d-flex justify-content-between align-items-center mb-2">
                <span className="small text-muted">Progresso da captura</span>
                <span className="fw-semibold">{productsState.progress}%</span>
              </div>
              <div className="progress" role="progressbar" aria-valuenow={productsState.progress} aria-valuemin="0" aria-valuemax="100">
                <div className="progress-bar" style={{ width: `${productsState.progress}%` }}></div>
              </div>
              {productsState.statusMessage && <div className="small text-primary mt-2">{productsState.statusMessage}</div>}
            </div>

            <div className="d-flex gap-2 mt-4">
              <button className="btn btn-sm btn-outline-secondary" onClick={selectAll} disabled={productsState.list.length === 0}>
                Selecionar todos
              </button>
              <button className="btn btn-sm btn-outline-secondary" onClick={deselectAll} disabled={productsState.list.length === 0}>
                Desmarcar todos
              </button>
              <button className="btn btn-sm btn-success ms-auto" onClick={sendToShopify} disabled={!connected || productsState.list.length === 0}>
                Enviar para Shopify
              </button>
            </div>
          </div>
        </div>
      </section>

      <section className="mb-5">
        <div className="card border-0 shadow-sm rounded-4">
          <div className="card-body">
            <h2 className="section-title h5 mb-3">3. Configurações de envio</h2>
            <div className="row g-3">
              <div className="col-md-4">
                <label className="form-label">Nome da coleção (opcional)</label>
                <input
                  type="text"
                  className="form-control"
                  name="collectionName"
                  value={sendOptions.collectionName}
                  onChange={handleSendOptionsChange}
                  placeholder="Coleção Importados"
                />
              </div>
              <div className="col-md-4">
                <label className="form-label">Tags (separadas por vírgula)</label>
                <input
                  type="text"
                  className="form-control"
                  name="tags"
                  value={sendOptions.tags}
                  onChange={handleSendOptionsChange}
                  placeholder="tag1, tag2, tag3"
                />
              </div>
              <div className="col-md-4">
                <label className="form-label">Fabricante</label>
                <input
                  type="text"
                  className="form-control"
                  name="vendor"
                  value={sendOptions.vendor}
                  onChange={handleSendOptionsChange}
                  placeholder="Microbots"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="pb-5">
        <h2 className="section-title h5 mb-3">Produtos capturados</h2>
        {productsState.list.length === 0 ? (
          <div className="alert alert-info">Nenhum produto capturado ainda. Informe uma URL e clique em "Capturar produtos".</div>
        ) : (
          <div className="row g-4">
            {productsState.list.map((product) => (
              <div className="col-12 col-md-6 col-lg-4" key={product.uid}>
                <div className="card card-product h-100 p-3">
                  <div className="d-flex justify-content-between align-items-start">
                    <div className="form-check">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        checked={Boolean(productsState.selected[product.uid])}
                        onChange={() => toggleSelect(product.uid)}
                      />
                    </div>
                    {product.sent && <span className="badge text-bg-success badge-status">✅ Produto enviado</span>}
                  </div>
                  {product.image ? (
                    <img src={product.image} alt={product.title} className="img-fluid my-3" />
                  ) : (
                    <div className="bg-light rounded my-3" style={{ height: '160px' }}></div>
                  )}
                  <h3 className="h6 text-primary">{product.title}</h3>
                  <p className="fw-semibold text-success">{product.price || 'Preço indisponível'}</p>
                  <p className="text-muted small" style={{ minHeight: '60px' }}>
                    {product.description ? product.description.slice(0, 200) : 'Sem descrição disponível.'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export default App;
