/**
 * Configurações Otimizadas do Baileys
 * Baseado na análise da Evolution API estável
 */

import pino from 'pino';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { fetchLatestBaileysVersion } from '@itsukichan/baileys';

// Tipos para configuração baseados na Evolution API
interface OptimizedBaileysConfig {
  connectTimeoutMs: number;
  defaultQueryTimeoutMs: number;
  keepAliveIntervalMs: number;
  retryRequestDelayMs: number;
  maxMsgRetryCount: number;
  browser: [string, string, string];
  logger: any;
  agent?: any;
  mode: 'evolution' | 'compatibility';
  // Novas configurações baseadas na Evolution API
  qrTimeout: number;
  fireInitQueries: boolean;
  generateHighQualityLinkPreview: boolean;
  markOnlineOnConnect: boolean;
  syncFullHistory: boolean;
  transactionOpts: {
    maxCommitRetries: number;
    delayBetweenTriesMs: number;
  };
  version?: number[];
}

interface ProxyConfig {
  enabled: boolean;
  host?: string;
  port?: number;
  auth?: string;
}

/**
 * Configurações baseadas na Evolution API (estável e consolidada)
 */
export const EVOLUTION_CONFIG = {
  // Configurações de timeout e retry baseadas na Evolution API
  connectTimeoutMs: 30_000,
  defaultQueryTimeoutMs: 60_000,
  keepAliveIntervalMs: 30_000,
  qrTimeout: 45_000,
  retryRequestDelayMs: 350,
  maxMsgRetryCount: 4,
  
  // Configurações específicas da Evolution API
  fireInitQueries: true,          // Ativar queries iniciais
  generateHighQualityLinkPreview: true, // Preview de links de alta qualidade
  markOnlineOnConnect: false,     // Não marcar online automaticamente
  syncFullHistory: false,         // Não sincronizar histórico completo por padrão
  
  // Configurações de transação da Evolution
  transactionOpts: {
    maxCommitRetries: 10,
    delayBetweenTriesMs: 3000
  },
  
  // Browser baseado na Evolution API
  browser: ["Bchat", "", ""] as [string, string, string]
};

/**
 * Configurações padrão do Baileys (fallback)
 */
export const BAILEYS_DEFAULTS = {
  connectTimeoutMs: 20000,
  defaultQueryTimeoutMs: 60000,
  keepAliveIntervalMs: 30000,
  retryRequestDelayMs: 250,
  maxMsgRetryCount: 5,
  browser: ["Bchat", "", ""] as [string, string, string]
};

/**
 * Configurações de compatibilidade (baseadas no backend_old)
 */
export const COMPATIBILITY_CONFIG = {
  // Configurações de timeout e retry para compatibilidade
  connectTimeoutMs: 60_000,
  defaultQueryTimeoutMs: 60_000,
  keepAliveIntervalMs: 25_000,
  qrTimeout: 60_000,
  retryRequestDelayMs: 500,
  maxMsgRetryCount: 3,
  
  // Configurações Evolution API (valores padrão para compatibilidade)
  fireInitQueries: false,         // Desabilitado para compatibilidade
  generateHighQualityLinkPreview: false, // Desabilitado para compatibilidade
  markOnlineOnConnect: false,
  syncFullHistory: false,
  
  // Configurações de transação para compatibilidade
  transactionOpts: {
    maxCommitRetries: 5,          // Menor para compatibilidade
    delayBetweenTriesMs: 2000
  },
  
  // Browser simples como no backend_old
  browser: ["Bchat", "", ""] as [string, string, string],
  
  // Reconexão simples
  simpleReconnect: true,
  reconnectDelay: 2000
};

/**
 * Classe para gerenciar configurações do Baileys
 */
export class BaileysConfigManager {
  private mode: 'evolution' | 'compatibility' = 'evolution';
  private failureCount = 0;
  private maxFailures = 3;
  private logger: any;

  constructor() {
    this.logger = this.createLogger();
  }

  /**
   * Cria logger estruturado
   */
  private createLogger() {
    return pino({
      level: process.env.BAILEYS_LOG_LEVEL || 'info',
      formatters: {
        level: (label) => ({ level: label }),
        bindings: (bindings) => ({
          pid: bindings.pid,
          hostname: bindings.hostname,
          service: 'baileys-api'
        })
      },
      serializers: {
        error: pino.stdSerializers.err,
        timeout: (timeout: any) => ({
          duration: timeout.duration,
          operation: timeout.operation,
          timestamp: timeout.timestamp
        })
      }
    });
  }

  /**
   * Cria agente proxy se configurado
   */
  private createProxyAgent(proxyConfig: ProxyConfig) {
    if (!proxyConfig.enabled) return undefined;
    
    try {
      const proxyUrl = `http://${proxyConfig.host}:${proxyConfig.port}`;
      return new HttpsProxyAgent(proxyUrl, {
        timeout: 15000, // 15 segundos
        keepAlive: true,
        keepAliveMsecs: 30000
      });
    } catch (error) {
      this.logger.warn('Proxy configuration failed, using direct connection', { error });
      return undefined;
    }
  }

  /**
   * Obtém configuração baseada no modo atual
   */
  getConfig(proxyConfig?: ProxyConfig): OptimizedBaileysConfig {
    const baseConfig = this.mode === 'compatibility' 
      ? COMPATIBILITY_CONFIG 
      : EVOLUTION_CONFIG;

    return {
      ...baseConfig,
      logger: this.createModeSpecificLogger(),
      agent: proxyConfig ? this.createProxyAgent(proxyConfig) : undefined,
      mode: this.mode
    };
  }

  /**
   * Cria logger específico para o modo
   */
  private createModeSpecificLogger() {
    const level = this.mode === 'compatibility' ? 'error' : 'info';
    
    return pino({
      level,
      formatters: {
        level: (label) => ({ level: label }),
        bindings: (bindings) => ({
          pid: bindings.pid,
          hostname: bindings.hostname,
          service: 'baileys-api',
          mode: this.mode
        })
      }
    });
  }

  /**
   * Registra falha de timeout e ajusta modo se necessário
   */
  handleTimeoutFailure(error: any) {
    if (error?.output?.statusCode === 408) {
      this.failureCount++;
      
      this.logger.warn('Timeout 408 detected', {
        failureCount: this.failureCount,
        maxFailures: this.maxFailures,
        currentMode: this.mode
      });

      if (this.failureCount >= this.maxFailures && this.mode === 'evolution') {
        this.switchToCompatibilityMode();
      }
    }
  }

  /**
   * Muda para modo de compatibilidade
   */
  private switchToCompatibilityMode() {
    this.mode = 'compatibility';
    this.failureCount = 0;
    
    this.logger.warn('Switching to compatibility mode due to repeated timeouts', {
      previousMode: 'evolution',
      newMode: 'compatibility'
    });
  }

  /**
   * Reseta contador de falhas (chamado em conexão bem-sucedida)
   */
  resetFailureCount() {
    if (this.failureCount > 0) {
      this.logger.info('Connection successful, resetting failure count', {
        previousFailureCount: this.failureCount
      });
      this.failureCount = 0;
    }
  }

  /**
   * Força modo específico
   */
  setMode(mode: 'evolution' | 'compatibility') {
    this.mode = mode;
    this.failureCount = 0;
    
    this.logger.info('Mode manually changed', {
      newMode: mode
    });
  }

  /**
   * Obtém modo atual
   */
  getCurrentMode(): 'evolution' | 'compatibility' {
    return this.mode;
  }

  /**
   * Obtém estatísticas
   */
  getStats() {
    return {
      mode: this.mode,
      failureCount: this.failureCount,
      maxFailures: this.maxFailures
    };
  }
}

/**
 * Classe para gerenciar reconexão com backoff exponencial
 */
export class ReconnectionManager {
  private retryCount = 0;
  private maxRetries = 5;
  private baseDelay = 2000;
  private logger: any;

  constructor(logger?: any) {
    this.logger = logger || pino({ level: 'info' });
  }

  /**
   * Executa reconexão com backoff exponencial
   */
  async reconnect<T>(createSocket: () => Promise<T>): Promise<T> {
    if (this.retryCount >= this.maxRetries) {
      const error = new Error(`Max reconnection attempts reached (${this.maxRetries})`);
      this.logger.error('Reconnection failed', {
        retryCount: this.retryCount,
        maxRetries: this.maxRetries
      });
      throw error;
    }

    const delay = this.baseDelay * Math.pow(2, this.retryCount);
    
    this.logger.info('Attempting reconnection', {
      attempt: this.retryCount + 1,
      maxRetries: this.maxRetries,
      delay
    });

    await new Promise(resolve => setTimeout(resolve, delay));
    
    this.retryCount++;
    
    try {
      const result = await createSocket();
      this.reset();
      return result;
    } catch (error) {
      this.logger.warn('Reconnection attempt failed', {
        attempt: this.retryCount,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Reconexão simples (modo compatibilidade)
   */
  async simpleReconnect<T>(createSocket: () => Promise<T>, delay = 2000): Promise<T> {
    this.logger.info('Simple reconnection attempt', { delay });
    
    await new Promise(resolve => setTimeout(resolve, delay));
    
    try {
      const result = await createSocket();
      this.logger.info('Simple reconnection successful');
      return result;
    } catch (error) {
      this.logger.warn('Simple reconnection failed', {
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Reseta contador de tentativas
   */
  reset() {
    if (this.retryCount > 0) {
      this.logger.info('Reconnection successful, resetting retry count', {
        previousRetryCount: this.retryCount
      });
      this.retryCount = 0;
    }
  }

  /**
   * Obtém estatísticas
   */
  getStats() {
    return {
      retryCount: this.retryCount,
      maxRetries: this.maxRetries,
      baseDelay: this.baseDelay
    };
  }
}

/**
 * Instância global do gerenciador de configuração
 */
export const baileysConfigManager = new BaileysConfigManager();

/**
 * Instância global do gerenciador de reconexão
 */
export const reconnectionManager = new ReconnectionManager();

/**
 * Função utilitária para criar configuração otimizada
 */
export function createOptimizedBaileysConfig(proxyConfig?: ProxyConfig): OptimizedBaileysConfig {
  return baileysConfigManager.getConfig(proxyConfig);
}

/**
 * Função para obter versão do Baileys (compatível com Evolution API)
 */
export async function getBaileysVersion(): Promise<number[]> {
  try {
    const version = await fetchLatestBaileysVersion();
    return version.version;
  } catch (error) {
    // Fallback para versão padrão em caso de erro
    return [2, 2412, 54];
  }
}

/**
 * Função utilitária para lidar com erros de timeout
 */
export function handleBaileysError(error: any) {
  baileysConfigManager.handleTimeoutFailure(error);
}

/**
 * Função utilitária para resetar falhas
 */
export function resetBaileysFailures() {
  baileysConfigManager.resetFailureCount();
  reconnectionManager.reset();
}