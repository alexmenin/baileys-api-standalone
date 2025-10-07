# Sistema de Tratamento de LID (Linked Device)

## Visão Geral

O sistema de tratamento de LID foi aprimorado baseado nas melhores práticas da Evolution API, fornecendo um tratamento robusto e consistente para dispositivos vinculados do WhatsApp.

## Componentes Principais

### 1. LidHandlerService

Serviço especializado para tratamento de LID com as seguintes funcionalidades:

- **Processamento de RemoteJid**: Normaliza JIDs e LIDs para uso consistente
- **Cache Inteligente**: Sistema de cache com TTL para otimizar performance
- **Retry Logic**: Tentativas automáticas em caso de falha
- **Comparação de Contatos**: Verifica se dois IDs pertencem ao mesmo contato
- **Normalização de Mensagens**: Enriquece dados de mensagem com informações de LID

### 2. ContactMappingService Aprimorado

Integração com LidHandlerService para:

- **Enriquecimento de Contatos**: Inclui informações de LID e campos normalizados
- **Mapeamento Universal**: Funciona independente de instância
- **Validação de Consistência**: Verifica consistência entre JID e LID

### 3. WebhookEnrichmentMiddleware Atualizado

Middleware aprimorado que:

- **Normaliza Mensagens**: Usa LidHandlerService para processar mensagens
- **Enriquece Webhooks**: Adiciona informações de LID aos payloads
- **Estatísticas**: Fornece métricas sobre processamento de LID

## Exemplos de Uso

### Processando RemoteJid

```typescript
import LidHandlerService from './services/LidHandlerService';

// Processar um remoteJid (pode ser JID ou LID)
const result = await LidHandlerService.processRemoteJid(instanceId, '5511999999999@s.whatsapp.net');

console.log(result);
// {
//   originalRemoteJid: '5511999999999@s.whatsapp.net',
//   normalizedJid: '5511999999999@s.whatsapp.net',
//   lid: '5511999999999@lid', // se disponível
//   isLidFormat: false,
//   senderPn: '5511999999999'
// }
```

### Normalizando Dados de Mensagem

```typescript
// Normalizar dados de mensagem com informações de LID
const messageData = {
  key: {
    remoteJid: '5511999999999@lid',
    id: 'message_id'
  },
  message: { conversation: 'Hello' }
};

const normalizedMessage = await LidHandlerService.normalizeMessageData(instanceId, messageData);

console.log(normalizedMessage.key);
// {
//   remoteJid: '5511999999999@lid',
//   normalizedJid: '5511999999999@s.whatsapp.net',
//   lid: '5511999999999@lid',
//   senderPn: '5511999999999'
// }
```

### Comparando Contatos

```typescript
// Verificar se dois IDs pertencem ao mesmo contato
const sameContact = await LidHandlerService.areFromSameContact(
  instanceId,
  '5511999999999@s.whatsapp.net',
  '5511999999999@lid'
);

console.log(sameContact); // true
```

### Enriquecendo Contatos

```typescript
import ContactMappingService from './services/ContactMappingService';

// Enriquecer contato com informações de LID
const enrichedContact = await ContactMappingService.enrichContact(instanceId, '5511999999999@lid');

console.log(enrichedContact);
// {
//   originalId: '5511999999999@lid',
//   jid: '5511999999999@s.whatsapp.net',
//   lid: '5511999999999@lid',
//   normalizedJid: '5511999999999@s.whatsapp.net',
//   senderPn: '5511999999999',
//   isLidFormat: true,
//   preferredId: '5511999999999@lid',
//   isMapped: true,
//   lidInfo: {
//     isLidFormat: true,
//     originalRemoteJid: '5511999999999@lid',
//     normalizedJid: '5511999999999@s.whatsapp.net',
//     lid: '5511999999999@lid',
//     senderPn: '5511999999999'
//   }
// }
```

### Usando no Middleware de Webhook

```typescript
import WebhookEnrichmentMiddleware from './middleware/webhookEnrichment';

// Enriquecer payload de webhook
const enrichedPayload = await WebhookEnrichmentMiddleware.enrichWebhookPayload(
  instanceId,
  'messages.upsert',
  {
    messages: [{
      key: { remoteJid: '5511999999999@lid' },
      message: { conversation: 'Hello' }
    }]
  }
);

console.log(enrichedPayload.lidInfo);
// {
//   processedMessages: 1,
//   lidMappings: 1,
//   normalizedContacts: 1
// }
```

## Campos Adicionados

### Na Estrutura de Mensagem

- **normalizedJid**: JID normalizado para uso consistente
- **lid**: LID associado (se disponível)
- **senderPn**: Número do remetente extraído (similar ao Evolution API)
- **lidInfo**: Objeto com informações detalhadas do LID

### No Enriquecimento de Contatos

- **normalizedJid**: JID normalizado
- **senderPn**: Número de telefone extraído
- **isLidFormat**: Indica se o ID original é formato LID
- **lidInfo**: Informações detalhadas do processamento

### Nas Estatísticas de Webhook

- **processedMessages**: Número de mensagens processadas
- **lidMappings**: Número de mapeamentos LID encontrados
- **normalizedContacts**: Número de contatos normalizados

## Benefícios

1. **Compatibilidade**: Mantém compatibilidade com código existente
2. **Performance**: Sistema de cache reduz consultas desnecessárias
3. **Robustez**: Retry logic e tratamento de erros aprimorado
4. **Consistência**: Normalização padronizada de JIDs e LIDs
5. **Observabilidade**: Logs detalhados e estatísticas de uso
6. **Evolution API**: Baseado nas melhores práticas da Evolution API

## Configurações

### Cache

- **TTL**: 5 minutos (configurável)
- **Limpeza Automática**: A cada 10 minutos
- **Estatísticas**: Disponíveis via `getCacheStats()`

### Retry

- **Máximo de Tentativas**: 3
- **Delay**: 1 segundo (progressivo)
- **Backoff**: Exponencial

## Monitoramento

### Logs

Todos os componentes geram logs detalhados com prefixos identificáveis:

- `[LidHandler]`: Logs do LidHandlerService
- `[ContactMapping]`: Logs do ContactMappingService
- `[WebhookEnrichment]`: Logs do middleware

### Estatísticas

```typescript
// Estatísticas do cache
const cacheStats = LidHandlerService.getCacheStats();
console.log(cacheStats);
// { size: 150, expired: 10, active: 140 }

// Estatísticas de mapeamento
const mappingStats = await WebhookEnrichmentMiddleware.getMappingStats(instanceId);
console.log(mappingStats);
// { totalMappings: 500, activeMappings: 450, recentActivity: 25 }
```

## Migração

O sistema é totalmente compatível com o código existente. Para aproveitar os novos recursos:

1. **Importe os novos serviços** onde necessário
2. **Use os novos campos** disponíveis nas estruturas de dados
3. **Configure logs** para monitoramento
4. **Ajuste cache** se necessário para sua carga de trabalho

## Troubleshooting

### Cache não está funcionando

- Verifique se o TTL não está muito baixo
- Monitore logs de limpeza de cache
- Use `getCacheStats()` para diagnóstico

### Inconsistências de mapeamento

- Verifique logs de validação de consistência
- Use `refreshLidMapping()` para forçar atualização
- Monitore logs de erro de mapeamento

### Performance

- Ajuste tamanho do cache se necessário
- Monitore estatísticas de hit/miss
- Configure retry delays apropriados