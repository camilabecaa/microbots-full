# Sistema-Microbots-Full-v24.0

Plataforma completa para conectar lojas Shopify, capturar produtos de diferentes sites e enviá-los para a loja conectada. O projeto é composto por um backend em Node.js/Express e um frontend em React/Vite.

## Estrutura do projeto

```
Sistema-Microbots-Full-v24.0/
├── backend/             # API Node.js com Express, Axios, Cheerio e Playwright
├── frontend/            # Interface React + Vite + Bootstrap 5
└── start.bat            # Inicialização automática (Windows)
```

## Pré-requisitos

- Node.js 18 ou superior
- NPM 9 ou superior
- Windows 11 para execução do `start.bat`

## Configuração manual

### Backend

```bash
cd backend
npm install
npm run start
```

O backend será iniciado na porta **3001**.

### Frontend

Em outro terminal:

```bash
cd frontend
npm install
npm run dev
```

O frontend será iniciado na porta **5173**.

## Execução automática no Windows

Basta executar o arquivo `start.bat`. Ele instala as dependências (se necessário), inicia backend e frontend em janelas separadas e abre o navegador em `http://localhost:5173` após confirmar que o Vite está ativo.

## Funcionalidades principais

- Conexão persistente com a Shopify via sessão de servidor.
- Captura híbrida de produtos (Cheerio para HTML/Elementor e Playwright para páginas dinâmicas).
- Seleção individual de produtos capturados.
- Envio dos produtos selecionados para a Shopify via API GraphQL 2024-07.
- Criação automática de coleção, tags e fabricante conforme configurado.
- Interface moderna com status visual de conexão, barra de progresso e feedback detalhado.

## Variáveis de ambiente opcionais

Crie um arquivo `.env` dentro da pasta `backend` para customizar valores:

```
PORT=3001
CLIENT_ORIGIN=http://localhost:5173
SESSION_SECRET=sua_chave_segura
```

## Observações importantes

- O Playwright é utilizado somente quando a captura tradicional via Axios/Cheerio falhar; certifique-se de instalar os navegadores com `npx playwright install` caso necessário.
- As credenciais Shopify devem ter permissões para criar produtos e coleções através da API GraphQL.
- A aplicação mantém a sessão ativa até que o usuário clique em **Sair**.

## Testes de integração

O backend inclui uma suíte de testes que cobre o fluxo completo (conexão, captura, envio e logout) com mocks de APIs externas. Para executá-los, instale as dependências e rode o comando abaixo dentro da pasta `backend`:

```bash
npm install
npm test
```

> **Nota:** Os testes dependem de pacotes de desenvolvimento (`supertest`, `nock`) baixados do registry npm. Garanta acesso à internet para que a instalação ocorra com sucesso.
