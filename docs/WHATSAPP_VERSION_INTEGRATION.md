# Sistema de Versão Automática do WhatsApp Web

## Visão Geral

Este sistema implementa a integração automática com as versões mais recentes do WhatsApp Web, priorizando o **WPPConnect** como fonte principal e usando o **Baileys** como fallback. Isso garante que sua aplicação sempre use a versão mais atualizada disponível.

## 🚀 Funcionalidades

- ✅ **Integração com WPPConnect**: Busca automática da versão mais recente
- ✅ **Fallback Baileys**: Usa Baileys quando WPPConnect não está disponível
- ✅ **Cache Inteligente**: Sistema de cache com TTL configurável
- ✅ **API REST**: Endpoints para gerenciar versões
- ✅ **Comparação de Versões**: Verifica se há atualizações disponíveis
- ✅ **Monitoramento**: Estatísticas e informações de cache

## 📋 Componentes

### 1. WhatsAppVersionService

**Localização**: `src/services/WhatsAppVersionService.ts`

Serviço principal que gerencia as versões do WhatsApp Web.

```typescript
import { whatsAppVersionService } from './src/services/WhatsAppVersionService';

// Obter versão mais recente
const versionInfo = await whatsAppVersionService.getLatestVersion();
console.log(`Versão: ${versionInfo.version.join('.')} (Fonte: ${versionInfo.source})`);
```

### 2. WhatsAppVersionController

**Localização**: `src/controllers/WhatsAppVersionController.ts`

Controller com endpoints REST para gerenciar versões.

### 3. Rotas da API

**Localização**: `src/routes/whatsappVersionRoutes.ts`

Endpoints disponíveis:
- `GET /whatsapp-version/info` - Informações da versão atual
- `POST /whatsapp-version/force-update` - Forçar atualização
- `POST /whatsapp-version/compare` - Comparar versões
- `GET /whatsapp-version/cache/stats` - Estatísticas do cache
- `DELETE /whatsapp-version/cache` - Limpar cache

## 🔧 Configuração

### Variáveis de Ambiente

```bash
# Cache de versões (opcional)
WHATSAPP_VERSION_CACHE_TTL=1800000  # 30 minutos em ms
WHATSAPP_VERSION_CACHE_ENABLED=true

# URLs do WPPConnect (opcional - usa padrões se não definido)
WPP_CONNECT_URL=https://wppconnect.io/pt-BR/whatsapp-versions/
WPP_CONNECT_API_URL=https://api.wppconnect.io/whatsapp-versions/latest
```

### Integração no wbot.ts

O sistema já está integrado automaticamente no `wbot.ts`:

```typescript
// Buscar versão mais recente automaticamente
const { version, source } = await getLatestWhatsAppVersion();
logger.info(`📱 Usando WhatsApp Web versão ${version.join('.')} (fonte: ${source})`);

// Usar na configuração do socket
const sock = makeWASocket({
  version,
  // ... outras configurações
});
```

## 📖 Uso Básico

### 1. Obter Versão Mais Recente

```typescript
import { whatsAppVersionService } from './src/services/WhatsAppVersionService';

const versionInfo = await whatsAppVersionService.getLatestVersion();
console.log({
  version: versionInfo.version,      // [2, 3000, 1024480144]
  source: versionInfo.source,        // 'wppconnect' | 'baileys'
  isLatest: versionInfo.isLatest     // true/false
});
```

### 2. Comparar Versões

```typescript
const currentVersion = [2, 3000, 1024480144];
const latestVersion = [2, 3001, 1024480200];

const result = whatsAppVersionService.compareVersions(currentVersion, latestVersion);
// result > 0: latestVersion é mais nova
// result < 0: currentVersion é mais nova  
// result = 0: versões são iguais
```

### 3. Gerenciar Cache

```typescript
// Verificar informações do cache
const cacheInfo = whatsAppVersionService.getCacheInfo();
console.log({
  cached: cacheInfo.cached,           // true/false
  expiresIn: cacheInfo.expiresIn,     // ms até expirar
  version: cacheInfo.version          // versão em cache
});

// Limpar cache
whatsAppVersionService.clearCache();

// Forçar atualização (ignora cache)
const freshVersion = await whatsAppVersionService.getLatestVersion(true);
```

## 🌐 API REST

### Obter Informações da Versão

```bash
GET /whatsapp-version/info
Authorization: Bearer YOUR_TOKEN
```

**Resposta:**
```json
{
  "version": [2, 3000, 1024480144],
  "versionString": "2.3000.1024480144",
  "source": "wppconnect",
  "isLatest": true,
  "cache": {
    "cached": true,
    "expiresIn": 1234567,
    "version": [2, 3000, 1024480144]
  }
}
```

### Forçar Atualização

```bash
POST /whatsapp-version/force-update
Authorization: Bearer YOUR_TOKEN
```

### Comparar Versões

```bash
POST /whatsapp-version/compare
Authorization: Bearer YOUR_TOKEN
Content-Type: application/json

{
  "version1": [2, 3000, 1024480144],
  "version2": [2, 3001, 1024480200]
}
```

**Resposta:**
```json
{
  "result": 1,
  "version1String": "2.3000.1024480144",
  "version2String": "2.3001.1024480200",
  "message": "version2 é mais recente que version1"
}
```

### Estatísticas do Cache

```bash
GET /whatsapp-version/cache/stats
Authorization: Bearer YOUR_TOKEN
```

### Limpar Cache

```bash
DELETE /whatsapp-version/cache
Authorization: Bearer YOUR_TOKEN
```

## 🔍 Exemplo Prático

Veja o exemplo completo em: `examples/whatsapp-version-integration-example.ts`

```bash
# Executar exemplo
cd baileys-api-standalone
npx ts-node examples/whatsapp-version-integration-example.ts

# Executar testes
npx ts-node examples/whatsapp-version-integration-example.ts --test
```

## 🔄 Fluxo de Funcionamento

1. **Primeira Busca**: Tenta obter versão do WPPConnect
2. **Fallback**: Se WPPConnect falhar, usa Baileys
3. **Cache**: Armazena resultado por 30 minutos (configurável)
4. **Validação**: Verifica se a versão é válida
5. **Retorno**: Retorna versão com informações da fonte

## 🛠️ Fontes de Versão

### WPPConnect (Prioridade 1)
- **URL**: https://wppconnect.io/pt-BR/whatsapp-versions/
- **API**: https://api.wppconnect.io/whatsapp-versions/latest
- **Vantagem**: Sempre atualizado com as versões mais recentes

### Baileys (Fallback)
- **Função**: `fetchLatestBaileysVersion()`
- **Vantagem**: Confiável e sempre disponível
- **Uso**: Quando WPPConnect não está acessível

## ⚡ Performance

- **Cache TTL**: 30 minutos (configurável)
- **Timeout**: 10 segundos para requisições HTTP
- **Retry**: Fallback automático entre fontes
- **Memory**: Cache em memória para acesso rápido

## 🔒 Segurança

- **Validação**: Todas as versões são validadas antes do uso
- **Sanitização**: URLs e dados são sanitizados
- **Error Handling**: Tratamento robusto de erros
- **Fallback**: Sempre há uma versão disponível

## 🐛 Troubleshooting

### Problema: WPPConnect não acessível

```bash
# Verificar conectividade
curl -I https://wppconnect.io/pt-BR/whatsapp-versions/

# Verificar logs
tail -f logs/app.log | grep "WhatsApp Version"
```

**Solução**: O sistema automaticamente usa Baileys como fallback.

### Problema: Cache não funcionando

```typescript
// Verificar configuração
const cacheInfo = whatsAppVersionService.getCacheInfo();
console.log('Cache Info:', cacheInfo);

// Limpar e recriar cache
whatsAppVersionService.clearCache();
const newVersion = await whatsAppVersionService.getLatestVersion();
```

### Problema: Versão inválida

```typescript
// Forçar atualização
whatsAppVersionService.clearCache();
const freshVersion = await whatsAppVersionService.getLatestVersion(true);

// Verificar formato
if (Array.isArray(freshVersion.version) && freshVersion.version.length === 3) {
  console.log('Versão válida:', freshVersion.version);
} else {
  console.error('Versão inválida:', freshVersion.version);
}
```

## 📊 Monitoramento

### Logs Importantes

```bash
# Busca de versão
"📱 Buscando versão do WhatsApp Web..."
"✅ Versão obtida do WPPConnect"
"⚠️ WPPConnect indisponível, usando Baileys"

# Cache
"💾 Versão obtida do cache"
"🔄 Cache expirado, buscando nova versão"

# Erros
"❌ Erro ao buscar versão do WPPConnect"
"❌ Erro ao buscar versão do Baileys"
```

### Métricas

- **Taxa de Cache Hit**: Percentual de acessos que usaram cache
- **Fonte Primária**: Quantas vezes WPPConnect foi usado
- **Fallback**: Quantas vezes Baileys foi usado
- **Tempo de Resposta**: Latência das requisições

## 🔮 Próximos Passos

- [ ] **Webhook de Atualização**: Notificar quando nova versão estiver disponível
- [ ] **Histórico de Versões**: Manter histórico das versões usadas
- [ ] **Métricas Avançadas**: Dashboard com estatísticas detalhadas
- [ ] **Auto-Update**: Reconexão automática quando nova versão for detectada
- [ ] **Multiple Sources**: Suporte a múltiplas fontes de versão

## 📚 Referências

- [WPPConnect](https://wppconnect.io/pt-BR/whatsapp-versions/)
- [Baileys Documentation](https://github.com/WhiskeySockets/Baileys)
- [WhatsApp Web Versions](https://web.whatsapp.com/)

---

**Desenvolvido com ❤️ para manter sua aplicação sempre atualizada com as versões mais recentes do WhatsApp Web!**