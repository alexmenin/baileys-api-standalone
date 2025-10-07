// Configuração para webhooks de instâncias individuais
// Este arquivo define as configurações para webhooks das instâncias

export const DEFAULT_WEBHOOK_EVENTS = [
  "connection.update",
  "messages.upsert",
  "messages.update",
  "qr.update",
  "status.update",
  "presence.update",
  "groups.update",
  "groups.upsert",
  "call",
  "chats.update",
  "contacts.update",
  "blocklist.update",
  "contacts.upsert",
  "group-participants.update"
];

// Tempo mínimo entre envios do mesmo tipo de evento (em milissegundos)
export const WEBHOOK_DEBOUNCE_MS = 1000;

// Número de tentativas para reenvio em caso de falha
export const WEBHOOK_MAX_RETRIES = 3;

// Timeout para requisições webhook (em milissegundos)
export const WEBHOOK_TIMEOUT_MS = 30000; // 30 segundos - timeout aumentado para melhor performance