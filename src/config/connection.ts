/**
 * SISTEMA DE CONTROLE DE CONEXÃO ULTRA-EFICIENTE
 * 
 * Configurações centralizadas para gerenciamento inteligente de conexões WhatsApp
 * - Timeouts otimizados
 * - Controle de tentativas
 * - Debounce inteligente
 * - Estados simplificados
 */

// ESTADOS SIMPLIFICADOS DE CONEXÃO
export enum ConnectionStatus {
  DISCONNECTED = 'DISCONNECTED',
  CONNECTING = 'CONNECTING', 
  QR_READY = 'QR_READY',
  PAIRING = 'PAIRING',
  CONNECTED = 'CONNECTED',
  FAILED = 'FAILED'
}

// CONFIGURAÇÕES OTIMIZADAS
export const CONNECTION_CONFIG = {
  // Timeouts otimizados baseados em testes reais
  INITIALIZATION_TIMEOUT: 30000,     // 30s - tempo máximo para inicializar
  QR_GENERATION_TIMEOUT: 15000,      // 15s - tempo para gerar QR
  CONNECTION_TIMEOUT: 45000,         // 45s - tempo total para conectar
  PAIRING_TIMEOUT: 120000,           // 2min - tempo para pareamento
  
  // Tentativas e delays
  MAX_RETRY_ATTEMPTS: 5,             // Máximo 5 tentativas
  RETRY_DELAYS: [2000, 5000, 10000, 20000, 30000], // Delays progressivos
  MAX_QR_GENERATIONS: 3,             // Máximo 3 QR codes por sessão
  
  // Debounce e throttling
  WEBHOOK_DEBOUNCE: 1000,            // 1s debounce para webhooks
  STATUS_UPDATE_DEBOUNCE: 500,       // 500ms debounce para status
  QR_UPDATE_DEBOUNCE: 200,           // 200ms debounce para QR
  
  // Limpeza e manutenção
  SESSION_CLEANUP_INTERVAL: 300000,  // 5min - limpeza de sessões inativas
  WEBHOOK_CACHE_TTL: 30000,          // 30s - TTL do cache de webhooks
  STATE_CACHE_TTL: 60000,            // 1min - TTL do cache de estados
  
  // Saúde da conexão
  HEALTH_CHECK_INTERVAL: 30000,      // 30s - verificação de saúde (mais frequente)
  STABILITY_TIMEOUT: 20000,          // 20s - tempo para considerar estável (maior tolerância)
  KEEP_ALIVE_INTERVAL: 30000,        // 30s - keep alive
};

// MAPEAMENTO DE ESTADOS INTERNOS PARA EXTERNOS
export const STATUS_MAPPING = {
  // Estados internos do Baileys -> Estados simplificados
  'close': ConnectionStatus.DISCONNECTED,
  'connecting': ConnectionStatus.CONNECTING,
  'open': ConnectionStatus.CONNECTED,
  
  // Estados customizados
  'qr': ConnectionStatus.QR_READY,
  'pairing': ConnectionStatus.PAIRING,
  'timeout': ConnectionStatus.FAILED,
  'error': ConnectionStatus.FAILED
};

// EVENTOS DE WEBHOOK OTIMIZADOS
export const WEBHOOK_EVENTS = {
  // Eventos essenciais apenas
  CONNECTION_UPDATE: 'connection.update',
  QR_CODE: 'qr.ready',
  PAIRING_CODE: 'pairing.ready',
  MESSAGE: 'message.received',
  STATUS_CHANGE: 'status.changed'
};

// CONFIGURAÇÕES DE RETRY INTELIGENTE
export interface RetryConfig {
  maxAttempts: number;
  delays: number[];
  backoffMultiplier: number;
  jitter: boolean;
}

export const RETRY_CONFIGS: Record<string, RetryConfig> = {
  connection: {
    maxAttempts: 3,
    delays: [2000, 5000, 10000],
    backoffMultiplier: 1.5,
    jitter: true
  },
  qr_generation: {
    maxAttempts: 3,
    delays: [1000, 3000, 5000],
    backoffMultiplier: 2,
    jitter: false
  },
  webhook: {
    maxAttempts: 5,
    delays: [500, 1000, 2000, 4000, 8000],
    backoffMultiplier: 2,
    jitter: true
  }
};

// LIMITES DE RECURSOS
export const RESOURCE_LIMITS = {
  MAX_CONCURRENT_CONNECTIONS: 100,    // Máximo de conexões simultâneas
  MAX_SESSIONS_PER_COMPANY: 10,      // Máximo de sessões por empresa
  MAX_WEBHOOK_QUEUE_SIZE: 1000,      // Máximo de webhooks na fila
  MAX_MEMORY_USAGE_MB: 512,          // Limite de memória por sessão
};

// CONFIGURAÇÕES DE MONITORAMENTO
export const MONITORING_CONFIG = {
  ENABLE_METRICS: true,
  METRICS_INTERVAL: 30000,           // 30s - coleta de métricas
  LOG_LEVEL: 'info',
  ENABLE_PERFORMANCE_TRACKING: true,
  ENABLE_ERROR_TRACKING: true
};

// HELPER FUNCTIONS
export const getRetryDelay = (attempt: number, config: RetryConfig): number => {
  const baseDelay = config.delays[Math.min(attempt, config.delays.length - 1)];
  const multiplier = Math.pow(config.backoffMultiplier, attempt);
  let delay = baseDelay * multiplier;
  
  // Adicionar jitter se habilitado
  if (config.jitter) {
    delay = delay * (0.5 + Math.random() * 0.5);
  }
  
  return Math.floor(delay);
};

export const isValidStatus = (status: string): status is ConnectionStatus => {
  return Object.values(ConnectionStatus).includes(status as ConnectionStatus);
};

export const mapInternalStatus = (internalStatus: string): ConnectionStatus => {
  return STATUS_MAPPING[internalStatus] || ConnectionStatus.DISCONNECTED;
};