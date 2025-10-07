import { logger } from '../utils/logger';
import { DisconnectReason } from '@itsukichan/baileys';
import { Boom } from '@hapi/boom';

/**
 * Serviço de reconexão robusto baseado na Evolution API
 * Implementa estratégias inteligentes de reconexão com backoff exponencial
 */
export class ReconnectionService {
  private reconnectAttempts = new Map<number, number>();
  private reconnectTimers = new Map<number, NodeJS.Timeout>();
  private lastDisconnectTime = new Map<number, number>();
  private consecutiveFailures = new Map<number, number>();
  
  // Configurações baseadas na Evolution API
  private readonly config = {
    MAX_RECONNECT_ATTEMPTS: 10,
    BASE_DELAY: 2000,
    MAX_DELAY: 60000,
    BACKOFF_MULTIPLIER: 1.5,
    FAST_RECONNECT_WINDOW: 30000, // 30 segundos
    FAILURE_RESET_TIME: 300000, // 5 minutos
    
    // Códigos que NÃO devem disparar reconexão (baseado na Evolution API)
    NO_RECONNECT_CODES: [
      DisconnectReason.loggedOut,
      DisconnectReason.badSession,
      DisconnectReason.multideviceMismatch
    ],
    
    // Códigos que devem usar reconexão rápida
    FAST_RECONNECT_CODES: [
      DisconnectReason.restartRequired,
      DisconnectReason.connectionReplaced
    ],
    
    // Códigos que indicam problemas temporários
    TEMPORARY_ISSUE_CODES: [
      DisconnectReason.timedOut,
      DisconnectReason.connectionLost,
      DisconnectReason.connectionClosed
    ]
  };

  /**
   * Determina se deve reconectar baseado no código de desconexão
   */
  shouldReconnect(lastDisconnect: any): boolean {
    const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
    
    if (!statusCode) {
      logger.warn('Código de desconexão não identificado, assumindo reconexão necessária');
      return true;
    }
    
    const shouldReconnect = !this.config.NO_RECONNECT_CODES.includes(statusCode);
    
    logger.info(`Análise de reconexão - Código: ${statusCode}, Reconectar: ${shouldReconnect}`);
    
    return shouldReconnect;
  }

  /**
   * Calcula o delay de reconexão baseado na Evolution API
   */
  private calculateReconnectDelay(instanceId: number, statusCode?: number): number {
    const attempts = this.reconnectAttempts.get(instanceId) || 0;
    const lastDisconnect = this.lastDisconnectTime.get(instanceId) || 0;
    const now = Date.now();
    
    // Reconexão rápida para códigos específicos
    if (statusCode && this.config.FAST_RECONNECT_CODES.includes(statusCode)) {
      logger.info(`Usando reconexão rápida para código ${statusCode}`);
      return 1000; // 1 segundo
    }
    
    // Se a última desconexão foi recente, usar delay mínimo
    if (now - lastDisconnect < this.config.FAST_RECONNECT_WINDOW) {
      logger.info('Desconexão recente detectada, usando delay mínimo');
      return this.config.BASE_DELAY;
    }
    
    // Backoff exponencial com jitter
    const exponentialDelay = this.config.BASE_DELAY * Math.pow(this.config.BACKOFF_MULTIPLIER, attempts);
    const jitter = Math.random() * 1000; // Adicionar jitter para evitar thundering herd
    const finalDelay = Math.min(exponentialDelay + jitter, this.config.MAX_DELAY);
    
    logger.info(`Delay de reconexão calculado: ${finalDelay}ms (tentativa ${attempts + 1})`);
    
    return finalDelay;
  }

  /**
   * Inicia processo de reconexão inteligente
   */
  async startReconnection(
    instanceId: number,
    instanceName: string,
    lastDisconnect: any,
    reconnectCallback: () => Promise<void>
  ): Promise<void> {
    const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
    
    // Verificar se deve reconectar
    if (!this.shouldReconnect(lastDisconnect)) {
      logger.info(`[${instanceName}] Reconexão não necessária para código ${statusCode}`);
      return;
    }
    
    // Limpar timer anterior se existir
    this.clearReconnectTimer(instanceId);
    
    // Incrementar tentativas
    const currentAttempts = (this.reconnectAttempts.get(instanceId) || 0) + 1;
    this.reconnectAttempts.set(instanceId, currentAttempts);
    this.lastDisconnectTime.set(instanceId, Date.now());
    
    // Verificar limite de tentativas
    if (currentAttempts > this.config.MAX_RECONNECT_ATTEMPTS) {
      logger.error(`[${instanceName}] Máximo de tentativas de reconexão atingido (${this.config.MAX_RECONNECT_ATTEMPTS})`);
      this.resetReconnectionState(instanceId);
      return;
    }
    
    // Calcular delay
    const delay = this.calculateReconnectDelay(instanceId, statusCode);
    
    logger.info(`[${instanceName}] Iniciando reconexão em ${delay}ms (tentativa ${currentAttempts}/${this.config.MAX_RECONNECT_ATTEMPTS})`);
    
    // Agendar reconexão
    const timer = setTimeout(async () => {
      try {
        logger.info(`[${instanceName}] Executando tentativa de reconexão ${currentAttempts}`);
        
        await reconnectCallback();
        
        // Sucesso - resetar contadores
        logger.info(`[${instanceName}] Reconexão bem-sucedida`);
        this.resetReconnectionState(instanceId);
        
      } catch (error) {
        logger.error(`[${instanceName}] Falha na reconexão (tentativa ${currentAttempts}): ${error.message}`);
        
        // Incrementar falhas consecutivas
        const failures = (this.consecutiveFailures.get(instanceId) || 0) + 1;
        this.consecutiveFailures.set(instanceId, failures);
        
        // Se ainda há tentativas, agendar próxima
        if (currentAttempts < this.config.MAX_RECONNECT_ATTEMPTS) {
          logger.info(`[${instanceName}] Agendando próxima tentativa de reconexão`);
          await this.startReconnection(instanceId, instanceName, lastDisconnect, reconnectCallback);
        } else {
          logger.error(`[${instanceName}] Todas as tentativas de reconexão falharam`);
          this.resetReconnectionState(instanceId);
        }
      }
    }, delay);
    
    this.reconnectTimers.set(instanceId, timer);
  }

  /**
   * Limpa timer de reconexão
   */
  clearReconnectTimer(instanceId: number): void {
    const timer = this.reconnectTimers.get(instanceId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(instanceId);
      logger.debug(`Timer de reconexão limpo para instância ${instanceId}`);
    }
  }

  /**
   * Reseta estado de reconexão após sucesso
   */
  resetReconnectionState(instanceId: number): void {
    this.reconnectAttempts.delete(instanceId);
    this.consecutiveFailures.delete(instanceId);
    this.clearReconnectTimer(instanceId);
    logger.debug(`Estado de reconexão resetado para instância ${instanceId}`);
  }

  /**
   * Força reset de falhas após período de estabilidade
   */
  resetFailuresIfStable(instanceId: number): void {
    const lastDisconnect = this.lastDisconnectTime.get(instanceId);
    if (lastDisconnect && Date.now() - lastDisconnect > this.config.FAILURE_RESET_TIME) {
      logger.info(`Resetando falhas consecutivas para instância ${instanceId} após período de estabilidade`);
      this.consecutiveFailures.delete(instanceId);
    }
  }

  /**
   * Obtém estatísticas de reconexão
   */
  getReconnectionStats(instanceId: number): {
    attempts: number;
    consecutiveFailures: number;
    hasActiveTimer: boolean;
    lastDisconnectTime?: number;
  } {
    return {
      attempts: this.reconnectAttempts.get(instanceId) || 0,
      consecutiveFailures: this.consecutiveFailures.get(instanceId) || 0,
      hasActiveTimer: this.reconnectTimers.has(instanceId),
      lastDisconnectTime: this.lastDisconnectTime.get(instanceId)
    };
  }

  /**
   * Limpa todos os timers e estados
   */
  cleanup(): void {
    // Limpar todos os timers
    for (const timer of this.reconnectTimers.values()) {
      clearTimeout(timer);
    }
    
    // Limpar todos os maps
    this.reconnectTimers.clear();
    this.reconnectAttempts.clear();
    this.lastDisconnectTime.clear();
    this.consecutiveFailures.clear();
    
    logger.info('Limpeza completa do serviço de reconexão realizada');
  }
}

// Instância singleton
export const reconnectionService = new ReconnectionService();