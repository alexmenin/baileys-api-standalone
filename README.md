# 🚀 API Baileys Standalone para WhatsApp

API Standalone completa para gerenciar múltiplas conexões do WhatsApp utilizando a biblioteca Baileys, com funcionalidades avançadas e sistema de webhooks robusto.

## 📋 Índice
- [Introdução](#introdução)
- [Requisitos](#requisitos)
- [Instalação](#instalação)
- [Autenticação](#autenticação)
- [Webhooks](#webhooks)
- [Rotas Básicas](#rotas-básicas)
  - [Status da API](#status-da-api)
  - [Instâncias WhatsApp](#instâncias-whatsapp)
  - [Mensagens Básicas](#mensagens-básicas)
  - [Mensagens com Mídia](#mensagens-com-mídia)
  - [Mensagens Interativas](#mensagens-interativas)
- [Funcionalidades Avançadas](#funcionalidades-avançadas)
  - [PIX e Pagamentos](#pix-e-pagamentos)
  - [E-commerce](#e-commerce)
  - [Mensagens de Convite](#mensagens-de-convite)
  - [Compartilhamento de Contato](#compartilhamento-de-contato)
  - [Gerenciamento de Mensagens](#gerenciamento-de-mensagens)
  - [Flow Messages](#flow-messages)
- [Sistema de Polls](#sistema-de-polls)
- [Exemplos Práticos](#exemplos-práticos)

## 🌟 Introdução

Esta API é uma versão completa e standalone do serviço Baileys para WhatsApp, permitindo gerenciar múltiplas conexões do WhatsApp com funcionalidades avançadas como:

- ✅ Múltiplas instâncias simultâneas
- ✅ Sistema de webhooks robusto
- ✅ Descriptografação automática de polls
- ✅ Pagamentos via PIX
- ✅ E-commerce integrado
- ✅ Mensagens interativas avançadas
- ✅ Gerenciamento completo de mensagens
- ✅ Flow messages (Galaxy)
- ✅ Cards e templates personalizados
- ✅ **Reconexão robusta com backoff exponencial**
- ✅ **Inicialização sequencial de sessões**
- ✅ **Configurações avançadas de timeout**
- ✅ **Suporte a proxy HTTP/HTTPS**
- ✅ **Limpeza automática de recursos**

## 📋 Requisitos

- Node.js 16+
- PostgreSQL
- Yarn ou NPM

## 🛠️ Instalação

1. **Clone o repositório:**
```bash
git clone https://github.com/seu-usuario/baileys-api-standalone.git
cd baileys-api-standalone
```

2. **Instale as dependências:**
```bash
yarn install
```

3. **Configure o ambiente:**
Crie o arquivo `.env` com as seguintes variáveis:
```env
     NODE_ENV=development
     PORT=8084
     
     # Database
     DB_DIALECT=postgres
DB_HOST=localhost
DB_USER=codechat
DB_PASS=BlN1qUp7mUSU002wja4L
DB_NAME=codechat
DB_PORT=5432
```

4. **Configure o banco de dados:**
```bash
yarn db:setup
yarn db:migrate
```

5. **Inicie o servidor:**
```bash
yarn start
```

## 🔐 Autenticação

Todas as rotas exigem autenticação via token Bearer. Adicione o header `Authorization`:

```bash
Authorization: Bearer 2t0ZpZlKZCDHuwEc32UrUGgL97bj16S98J4B9O5UMaycTBTF2FauoHmJG26z9tcZQeSwOaOHcdr6wAReKXC3yQVAFYptsojfTVZJujbVzJpiS8OAGs9SRIw9BD4v72ekt5zbECgWF4KHfYQ2OySG1YYMk9xlRDQRfFPjRyXzZbjCE28kgD8EjTF53OQd45d74tHuQgtBphOmOswbs6kzokq6ySOXP8lWGDtWj5CLO2t0YOMzd3LJy19qojdMdAVlouM3DTJRLojGbmMzxEw6rhtT0khBRPptYKXYpjZIdWHjbFbsPmdcb7hw5FFHLawteUTdfWYsbgCZUfAqzJeh6JqkeGx7QAGvyQae4sedV2aqI0TLZuoxtVVgsb9h3bVaPHkpkWwS0KDwyRdbSdt1VhDSo1mJfa4ZrZTsr9HX0KR0woCzWsgKfRC6S2qHaXOtFzZvJJGlRc6HioEqz1CWF6c2HkuAYgPE1QcvZGRUkXaxZkT4pPoGquxhuMwZY0Du
```

## ⚙️ Configurações Avançadas

### Configurações de Reconexão e Estabilidade

A API inclui configurações avançadas para garantir máxima estabilidade:

```env
# Timeouts (em milissegundos)
CONNECT_TIMEOUT=60000          # Timeout para conexão inicial
DEFAULT_QUERY_TIMEOUT=60000    # Timeout para queries
AUTH_TIMEOUT=60000             # Timeout para autenticação

# Reconexão Robusta
MAX_RECONNECT_ATTEMPTS=5       # Máximo de tentativas de reconexão
RECONNECT_BASE_DELAY=2000      # Delay base para reconexão (2s)
RECONNECT_MAX_DELAY=30000      # Delay máximo para reconexão (30s)

# Inicialização Sequencial
SEQUENTIAL_INIT_DELAY=3000     # Delay entre inicializações (3s)
BATCH_SIZE=3                   # Sessões simultâneas para dados salvos
BATCH_DELAY=2000               # Delay entre lotes (2s)
```

### Configurações de Proxy

Para usar proxy HTTP/HTTPS:

```env
PROXY_ENABLED=true
PROXY_HOST=proxy.example.com
PROXY_PORT=8080
PROXY_USERNAME=username        # Opcional
PROXY_PASSWORD=password        # Opcional
```

### Funcionalidades Implementadas

- **🔄 Reconexão Robusta**: Backoff exponencial com limite de tentativas
- **⏱️ Timeouts Configuráveis**: Controle fino sobre timeouts de conexão
- **🔗 Suporte a Proxy**: Conexões através de proxy HTTP/HTTPS
- **📋 Inicialização Sequencial**: Evita sobrecarga na inicialização
- **🧹 Limpeza Automática**: Gerenciamento inteligente de recursos
- **📊 Logs Detalhados**: Monitoramento completo de todas as operações

## 📡 Webhooks

### Configurar Webhook
```http
POST /webhook/set/:instanceId
Content-Type: application/json

{
  "url": "https://seu-servidor.com/webhook"
}
```

### Obter Webhook Configurado
```http
GET /webhook/get/:instanceId
```

### Eventos Disponíveis
- `status.update` - Mudanças de status da instância
- `qr.update` - Atualizações de QR Code
- `messages.upsert` - Novas mensagens
- `messages.update` - Mensagens atualizadas
- `poll.created` - Polls criados
- `poll.vote` - Votos em polls (descriptografados)
- `presence.update` - Atualizações de presença
- `groups.update` - Atualizações de grupos
- `call` - Chamadas recebidas

---

## 🔧 Rotas Básicas

### Status da API

#### Verificar Saúde da API
```http
GET /health
```

**Resposta:**
```json
{
  "status": "OK",
  "timestamp": "2023-08-28T14:30:45.123Z"
}
```

### Instâncias WhatsApp

#### Listar Instâncias
```http
GET /whatsapp
```

#### Criar Nova Instância
```http
POST /whatsapp
Content-Type: application/json

{
  "name": "Minha Instância"
}
```

#### Obter Detalhes da Instância
```http
GET /whatsapp/:whatsappId
```

#### Remover Instância
```http
DELETE /whatsapp/:whatsappId
```

#### Obter QR Code
```http
GET /whatsapp/qrcode/:whatsappId
```

#### Solicitar Novo QR Code
```http
POST /whatsapp/qrcode/:whatsappId
```

### Mensagens Básicas

#### Enviar Mensagem de Texto
```http
POST /message/send
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "body": "Olá! Como você está?",
  "quotedMessageId": "MESSAGE_ID_OPCIONAL"
}
```

#### Marcar como Lida/Não Lida
```http
POST /message/readunread/:instanceId
Content-Type: application/json

{
  "to": "5516992578488@s.whatsapp.net",
  "messageId": "MESSAGE_ID",
  "read": true
}
```

### Mensagens com Mídia

#### Enviar Mídia
```http
POST /message/media
Content-Type: multipart/form-data

instanceId: 1
to: 5516992578488@s.whatsapp.net
caption: Legenda opcional
file: [ARQUIVO]
ptt: true (para áudio como mensagem de voz)
```

#### Enviar View Once
```http
POST /message/viewonce
Content-Type: multipart/form-data

instanceId: 1
to: 5516992578488@s.whatsapp.net
caption: Visualização única
file: [ARQUIVO_IMAGEM_OU_VIDEO]
```

### Mensagens Interativas

#### Enviar Botões
```http
POST /message/buttons
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "message": "Escolha uma opção:",
  "title": "Menu Principal",
  "footer": "Powered by BChat",
  "buttons": [
    {
      "id": "opcao1",
      "text": "Opção 1"
    },
    {
      "id": "opcao2", 
      "text": "Opção 2"
    }
  ]
}
```

#### Enviar Lista
```http
POST /message/list
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "text": "Selecione um item:",
  "title": "Lista de Opções",
  "footer": "Escolha uma opção",
  "buttonText": "Ver Lista",
  "sections": [
    {
      "title": "Categoria 1",
      "rows": [
        {
          "rowId": "item1",
          "title": "Item 1",
          "description": "Descrição do item 1"
        },
        {
          "rowId": "item2",
          "title": "Item 2", 
          "description": "Descrição do item 2"
        }
      ]
    }
  ]
}
```

---

## 🚀 Funcionalidades Avançadas

### PIX e Pagamentos

#### Enviar Mensagem PIX
```http
POST /message/pix
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "merchantName": "Loja Exemplo",
  "pixKey": "11999999999",
  "keyType": "PHONE",
  "amount": 150.50,
  "description": "Pagamento pelo produto X"
}
```

**Tipos de Chave PIX:** `CPF`, `CNPJ`, `PHONE`, `EMAIL`, `EVP`

#### Enviar Pagamento Avançado
```http
POST /message/advanced-payment
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "amount": 299.99,
  "currency": "BRL",
  "note": "Pagamento pelo serviço premium",
  "background": {
    "imageUrl": "https://exemplo.com/background.jpg"
  }
}
```

### E-commerce

#### Enviar Produto
```http
POST /message/product
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "productId": "PROD_001",
  "title": "Smartphone Premium", 
  "description": "Último lançamento com câmera de 108MP",
  "priceAmount1000": 199900,
  "currencyCode": "BRL",
  "retailerId": "LOJA_001",
  "productImage": "https://exemplo.com/smartphone.jpg",
  "url": "https://loja.exemplo.com/smartphone"
}
```

#### Enviar Pedido
```http
POST /message/order
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "orderId": "ORD_12345",
  "itemCount": 3,
  "totalAmount1000": 45990,
  "status": "PENDING",
  "surface": "CATALOG",
  "orderTitle": "Seu Pedido #12345",
  "sellerJid": "5511888888888@s.whatsapp.net"
}
```

### Mensagens de Convite

#### Convite de Admin
```http
POST /message/admin-invite
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "inviteJid": "GROUP_JID@g.us",
  "name": "Grupo Premium",
  "caption": "Você foi convidado para ser admin!",
  "expiration": 1703980800000,
  "thumbnail": "https://exemplo.com/group-thumb.jpg"
}
```

#### Convite de Grupo
```http
POST /message/group-invite
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "groupJid": "GROUP_JID@g.us",
  "name": "Meu Grupo Incrível",
  "caption": "Junte-se ao nosso grupo!",
  "code": "INVITE_CODE_HERE",
  "expiration": 1703980800000
}
```

### Compartilhamento de Contato

#### Compartilhar Número
```http
POST /message/share-phone
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net"
}
```

#### Solicitar Número
```http
POST /message/request-phone
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net"
}
```

### Mensagens Personalizadas

#### Enviar Cards
```http
POST /message/cards
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "cards": [
    {
      "header": "Card 1",
      "body": "Descrição do primeiro card",
      "footer": "Rodapé 1"
    },
    {
      "header": "Card 2", 
      "body": "Descrição do segundo card",
      "footer": "Rodapé 2"
    }
  ],
  "text": "Confira estes cards incríveis!"
}
```

#### Enviar Template
```http
POST /message/template
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "templateButtons": [
    {
      "index": 1,
      "urlButton": {
        "displayText": "Visitar Site",
        "url": "https://exemplo.com"
      }
    },
    {
      "index": 2,
      "callButton": {
        "displayText": "Ligar",
        "phoneNumber": "+5511999999999"
      }
    }
  ],
  "text": "Template com botões personalizados"
}
```

### E-commerce Avançado

#### Enviar Loja
```http
POST /message/shop
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "shop": {
    "name": "Minha Loja Online",
    "description": "Os melhores produtos você encontra aqui!",
    "url": "https://minhaloja.com"
  },
  "image": "https://exemplo.com/loja-banner.jpg"
}
```

#### Enviar Coleção
```http
POST /message/collection
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "collection": {
    "name": "Coleção Verão 2024",
    "description": "Novidades da estação",
    "itemCount": 25
  },
  "video": "https://exemplo.com/collection-video.mp4"
}
```

### Gerenciamento de Mensagens

#### Manter Mensagem
```http
POST /message/keep
Content-Type: application/json

{
  "instanceId": 1,
  "messageKey": {
    "remoteJid": "5516992578488@s.whatsapp.net",
    "id": "MESSAGE_ID",
    "fromMe": false
  },
  "type": "keep"
}
```

#### Enviar Chamada
```http
POST /message/call
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "name": "João Silva",
  "type": "video"
}
```

### Flow Messages

#### Enviar Flow Message
```http
POST /message/flow
Content-Type: application/json

{
  "instanceId": 1,
  "to": "5516992578488@s.whatsapp.net",
  "flowId": "FLOW_12345",
  "flowToken": "TOKEN_SEGURO",
  "flowCta": "Iniciar Fluxo",
  "text": "Clique para iniciar o fluxo personalizado",
  "footer": "Powered by Galaxy Flow"
}
```

---

## 🗳️ Sistema de Polls

O sistema automaticamente descriptografa votos de polls e envia via webhook:

### Eventos de Poll

#### Poll Criado
```json
{
  "event": "poll.created",
  "data": {
    "pollCreationMessage": {
      "name": "Qual sua cor favorita?",
      "options": ["Azul", "Verde", "Vermelho"],
      "selectableOptionsCount": 1
    },
    "messageKey": {
      "remoteJid": "5516992578488@s.whatsapp.net",
      "id": "MESSAGE_ID",
      "fromMe": true
    }
  }
}
```

#### Voto Descriptografado
```json
{
  "event": "poll.vote", 
  "data": {
    "decryptedVotes": [
      {
        "name": "Azul",
        "localId": 0,
        "count": 1,
        "voters": ["5516992578488@s.whatsapp.net"]
      }
    ],
    "voter": {
      "jid": "5516992578488@s.whatsapp.net",
      "fromMe": false
    }
  }
}
```

---

## 💡 Exemplos Práticos

### Fluxo Completo de E-commerce

```javascript
// 1. Enviar catálogo de produtos
const productMessage = await fetch('/message/product', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer SEU_TOKEN',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    instanceId: 1,
    to: "5516992578488@s.whatsapp.net",
    productId: "SMARTPHONE_001",
    title: "iPhone 15 Pro Max",
    description: "256GB, Titânio Natural",
    priceAmount1000: 899900,
    currencyCode: "BRL"
  })
});

// 2. Processar pedido
const orderMessage = await fetch('/message/order', {
  method: 'POST', 
  headers: {
    'Authorization': 'Bearer SEU_TOKEN',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    instanceId: 1,
    to: "5516992578488@s.whatsapp.net",
    orderId: "ORD_12345",
    itemCount: 1,
    totalAmount1000: 899900,
    status: "CONFIRMED"
  })
});

// 3. Solicitar pagamento PIX
const pixMessage = await fetch('/message/pix', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer SEU_TOKEN', 
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    instanceId: 1,
    to: "5516992578488@s.whatsapp.net",
    merchantName: "Loja Tech Premium",
    pixKey: "11999999999", 
    keyType: "PHONE",
    amount: 8999.00,
    description: "iPhone 15 Pro Max - Pedido #12345"
  })
});
```

### Sistema de Atendimento com Botões

```javascript
// Menu principal
const menuMessage = await fetch('/message/buttons', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer SEU_TOKEN',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    instanceId: 1,
    to: "5516992578488@s.whatsapp.net",
    message: "Bem-vindo ao nosso atendimento! Como posso ajudar?",
    title: "Central de Atendimento",
    footer: "Escolha uma das opções abaixo",
    buttons: [
      { id: "vendas", text: "💰 Vendas" },
      { id: "suporte", text: "🛠️ Suporte" },
      { id: "financeiro", text: "💳 Financeiro" }
    ]
  })
});
```

---

## 🛠️ Configurações Avançadas

### Variáveis de Ambiente

```env
# Servidor
NODE_ENV=production
PORT=8084

# Banco de Dados
DB_DIALECT=postgres
DB_HOST=localhost
DB_USER=codechat
DB_PASS=sua_senha_segura
DB_NAME=codechat
DB_PORT=5432

# Webhook
WEBHOOK_TIMEOUT=30000
WEBHOOK_MAX_RETRIES=3
WEBHOOK_DEBOUNCE_MS=1000

# Segurança
API_TOKEN=seu_token_super_seguro
```

### Scripts Disponíveis

```bash
# Desenvolvimento
yarn dev

# Produção
yarn build
yarn start

# Banco de dados
yarn db:setup
yarn db:migrate

# Testes
yarn test
```

---

## 🚨 Tratamento de Erros

### Códigos de Status HTTP

- `200` - Sucesso
- `400` - Erro na requisição
- `401` - Não autorizado
- `404` - Recurso não encontrado  
- `500` - Erro interno do servidor

### Formato de Erro

```json
{
  "error": true,
  "message": "Descrição do erro",
  "code": "ERROR_CODE",
  "details": {
    "field": "Detalhes específicos"
  }
}
```

---

## 📝 Notas Importantes

1. **Rate Limiting**: Respeite os limites do WhatsApp para evitar banimento
2. **Webhooks**: Configure URLs HTTPS válidas para receber eventos
3. **Instâncias**: Cada número precisa de uma instância separada
4. **QR Code**: Expira em aproximadamente 2 minutos
5. **Polls**: Votos são descriptografados automaticamente
6. **Mídia**: Arquivos devem ser acessíveis publicamente ou enviados via form-data

---

## 🆘 Suporte

Para dúvidas ou problemas:

1. Verifique os logs da aplicação
2. Consulte a documentação da API
3. Verifique o status das instâncias
4. Teste os webhooks configurados

---

**⚡ Desenvolvido com Baileys e muito ☕**