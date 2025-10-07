/**
 * GERENCIADOR DE CONEXÃO ULTRA-EFICIENTE
 * 
 * Centraliza todo o controle de estado, timeouts, tentativas e webhooks
 * para máxima eficiência e simplicidade
 */

import { EventEmitter } from 'events';
import { 
  ConnectionStatus, 
  CONNECTION_CONFIG, 
  RETRY_CONFIGS, 
  WEBHOOK_EVENTS,
  getRetryDelay,
  mapInternalStatus
} from '../config/connection';
import { logger } from '../utils/logger';

export interface ConnectionState {
  id: number;
  name: string;
  status: ConnectionStatus;
  qrcode?: string;
  lastUpdate: Date;
  retryCount: number;
  qrGenerationCount: number;
  isStable: boolean;
  error?: string;
  metrics: {
    connectionsAttempted: number;
    connectionsSuccessful: number;
    qrCodesGenerated: number;
    lastConnectionTime?: Date;
    totalUptime: number;
  };
}

export class ConnectionManager extends EventEmitter {
  private connections = new Map<number, ConnectionState>();
  private timers = new Map<string, NodeJS.Timeout>();
  private webhookQueue = new Map<string, any>();
  private lastWebhookSent = new Map<string, number>();
  private cleanupInterval?: NodeJS.Timeout;

  constructor() {
    super();
    this.setupCleanupInterval();
    this.setupMetricsCollection();
  }

  /**
   * INICIALIZAR CONEXÃO
   */
  public initializeConnection(id: number, name: string): ConnectionState {
    // Limpar conexão anterior se existir
    this.cleanup(id);

    const state: ConnectionState = {
      id,
      name,
      status: ConnectionStatus.CONNECTING,
      lastUpdate: new Date(),
      retryCount: 0,
      qrGenerationCount: 0,
      isStable: false,
      metrics: {
        connectionsAttempted: 1,
        connectionsSuccessful: 0,
        qrCodesGenerated: 0,
        totalUptime: 0
      }
    };

    this.connections.set(id, state);
    this.startConnectionTimeout(id);
    
    logger.info(`🚀 [${id}] Conexão inicializada: ${name}`);
    this.emitStatusChange(id, ConnectionStatus.CONNECTING);
    
    return state;
  }

  /**
   * ATUALIZAR STATUS DA CONEXÃO
   */
  public updateStatus(id: number, internalStatus: string, data?: any): boolean {
    const connection = this.connections.get(id);
    if (!connection) {
      logger.warn(`⚠️ [${id}] Tentativa de atualizar conexão inexistente`);
      return false;
    }

    const newStatus = mapInternalStatus(internalStatus);
    const previousStatus = connection.status;

    // Verificar se houve mudança real
    if (previousStatus === newStatus && !data?.qrcode) {
      return false; // Sem mudanças
    }

    // Atualizar estado
    connection.status = newStatus;
    connection.lastUpdate = new Date();
    
    // Processar dados específicos
    if (data?.qrcode && data.qrcode !== connection.qrcode) {
      connection.qrcode = data.qrcode;
      connection.qrGenerationCount++;
      connection.metrics.qrCodesGenerated++;
    }

    // Limpar timers baseado no novo status
    this.handleStatusTransition(id, previousStatus, newStatus);

    logger.info(`📊 [${id}] Status: ${previousStatus} → ${newStatus}`);
    
    // Emitir evento de mudança
    this.emitStatusChange(id, newStatus, data);
    
    return true;
  }

  /**
   * GERAR QR CODE
   */
  public generateQRCode(id: number, qrcode: string): boolean {
    const connection = this.connections.get(id);
    if (!connection) return false;

    // Verificar limite de gerações
    if (connection.qrGenerationCount >= CONNECTION_CONFIG.MAX_QR_GENERATIONS) {
      logger.warn(`⚠️ [${id}] Limite de QR codes atingido (${connection.qrGenerationCount})`);
      this.updateStatus(id, 'error', { error: 'QR generation limit exceeded' });
      return false;
    }

    // Verificar se é o mesmo QR
    if (connection.qrcode === qrcode) {
      return false; // QR duplicado
    }

    // Atualizar com novo QR
    connection.qrcode = qrcode;
    connection.qrGenerationCount++;
    connection.metrics.qrCodesGenerated++;
    connection.status = ConnectionStatus.QR_READY;
    connection.lastUpdate = new Date();

    logger.info(`📱 [${id}] QR Code gerado (${connection.qrGenerationCount}/${CONNECTION_CONFIG.MAX_QR_GENERATIONS})`);
    
    // Emitir webhook de QR
    this.emitWebhook(id, WEBHOOK_EVENTS.QR_CODE, {
      id,
      name: connection.name,
      qrcode,
      generation: connection.qrGenerationCount
    });

    return true;
  }

  /**
   * MARCAR COMO CONECTADO
   */
  public markConnected(id: number): void {
    const connection = this.connections.get(id);
    if (!connection) return;

    connection.status = ConnectionStatus.CONNECTED;
    connection.qrcode = undefined; // Limpar QR code
    connection.isStable = false;
    connection.retryCount = 0;
    connection.qrGenerationCount = 0;
    connection.metrics.connectionsSuccessful++;
    connection.metrics.lastConnectionTime = new Date();
    connection.lastUpdate = new Date();

    // Limpar todos os timers
    this.clearTimers(id);

    // Iniciar timer de estabilidade
    this.startStabilityTimer(id);

    logger.info(`✅ [${id}] Conectado com sucesso: ${connection.name}`);
    this.emitStatusChange(id, ConnectionStatus.CONNECTED);
  }

  /**
   * MARCAR COMO DESCONECTADO
   */
  public markDisconnected(id: number, reason?: string): void {
    const connection = this.connections.get(id);
    if (!connection) return;

    const wasConnected = connection.status === ConnectionStatus.CONNECTED;
    
    connection.status = ConnectionStatus.DISCONNECTED;
    connection.qrcode = undefined;
    connection.isStable = false;
    connection.error = reason;
    connection.lastUpdate = new Date();

    // Limpar timers
    this.clearTimers(id);

    if (wasConnected) {
      logger.info(`🔌 [${id}] Desconectado: ${connection.name} - ${reason || 'Motivo desconhecido'}`);
    }
    
    this.emitStatusChange(id, ConnectionStatus.DISCONNECTED, { reason });
  }

  /**
   * TENTAR RECONEXÃO
   */
  public async attemptReconnection(id: number, reason: string): Promise<boolean> {
    const connection = this.connections.get(id);
    if (!connection) return false;

    // Verificar limite de tentativas
    if (connection.retryCount >= CONNECTION_CONFIG.MAX_RETRY_ATTEMPTS) {
      logger.error(`❌ [${id}] Limite de tentativas atingido (${connection.retryCount})`);
      this.updateStatus(id, 'error', { error: 'Max retry attempts exceeded' });
      return false;
    }

    connection.retryCount++;
    connection.metrics.connectionsAttempted++;
    
    const retryConfig = RETRY_CONFIGS.connection;
    const delay = getRetryDelay(connection.retryCount - 1, retryConfig);

    logger.info(`🔄 [${id}] Tentativa ${connection.retryCount}/${CONNECTION_CONFIG.MAX_RETRY_ATTEMPTS} em ${delay}ms - ${reason}`);

    // Agendar reconexão
    const timerId = `reconnect-${id}`;
    this.timers.set(timerId, setTimeout(() => {
      this.timers.delete(timerId);
      this.emit('reconnect', id);
    }, delay));

    return true;
  }

  /**
   * OBTER ESTADO DA CONEXÃO
   */
  public getConnectionState(id: number): ConnectionState | undefined {
    return this.connections.get(id);
  }

  /**
   * OBTER TODAS AS CONEXÕES
   */
  public getAllConnections(): ConnectionState[] {
    return Array.from(this.connections.values());
  }

  /**
   * LIMPAR CONEXÃO
   */
  public cleanup(id: number): void {
    const connection = this.connections.get(id);
    if (connection) {
      logger.info(`🧹 [${id}] Limpando conexão: ${connection.name}`);
    }

    this.clearTimers(id);
    this.connections.delete(id);
    
    // Limpar cache de webhooks relacionados
    const webhookKeys = Array.from(this.lastWebhookSent.keys()).filter(key => key.startsWith(`${id}-`));
    webhookKeys.forEach(key => this.lastWebhookSent.delete(key));
  }

  /**
   * GERENCIAR TRANSIÇÕES DE STATUS
   */
  private handleStatusTransition(id: number, from: ConnectionStatus, to: ConnectionStatus): void {
    // Limpar timers baseado na transição
    switch (to) {
      case ConnectionStatus.CONNECTED:
        this.clearTimers(id);
        this.startStabilityTimer(id);
        break;
      
      case ConnectionStatus.QR_READY:
        this.clearTimer(`connection-timeout-${id}`);
        this.startQRTimeout(id);
        break;
      
      case ConnectionStatus.FAILED:
      case ConnectionStatus.DISCONNECTED:
        this.clearTimers(id);
        break;
    }
  }

  /**
   * EMITIR MUDANÇA DE STATUS
   */
  private emitStatusChange(id: number, status: ConnectionStatus, data?: any): void {
    const connection = this.connections.get(id);
    if (!connection) return;

    // Debounce para evitar spam
    const webhookKey = `${id}-status`;
    const now = Date.now();
    const lastSent = this.lastWebhookSent.get(webhookKey) || 0;
    
    if (now - lastSent < CONNECTION_CONFIG.STATUS_UPDATE_DEBOUNCE) {
      return; // Debounce ativo
    }

    this.lastWebhookSent.set(webhookKey, now);

    // Emitir webhook
    this.emitWebhook(id, WEBHOOK_EVENTS.STATUS_CHANGE, {
      id,
      name: connection.name,
      status,
      isStable: connection.isStable,
      retryCount: connection.retryCount,
      lastUpdate: connection.lastUpdate,
      ...data
    });

    // Emitir evento interno
    this.emit('status-change', { id, status, connection });
  }

  /**
   * EMITIR WEBHOOK
   */
  private emitWebhook(id: number, event: string, data: any): void {
    const webhookKey = `${id}-${event}`;
    
    // Debounce baseado no tipo de evento
    const debounceTime = event === WEBHOOK_EVENTS.QR_CODE ? 
      CONNECTION_CONFIG.QR_UPDATE_DEBOUNCE : 
      CONNECTION_CONFIG.WEBHOOK_DEBOUNCE;
    
    const now = Date.now();
    const lastSent = this.lastWebhookSent.get(webhookKey) || 0;
    
    if (now - lastSent < debounceTime) {
      return; // Debounce ativo
    }

    this.lastWebhookSent.set(webhookKey, now);

    // Emitir evento para processamento externo
    this.emit('webhook', { id, event, data });
    
    logger.debug(`📡 [${id}] Webhook: ${event}`);
  }

  /**
   * TIMERS DE CONTROLE
   */
  private startConnectionTimeout(id: number): void {
    const timerId = `connection-timeout-${id}`;
    this.timers.set(timerId, setTimeout(() => {
      this.timers.delete(timerId);
      logger.warn(`⏰ [${id}] Timeout de conexão`);
      this.attemptReconnection(id, 'Connection timeout');
    }, CONNECTION_CONFIG.CONNECTION_TIMEOUT));
  }

  private startQRTimeout(id: number): void {
    const timerId = `qr-timeout-${id}`;
    this.timers.set(timerId, setTimeout(() => {
      this.timers.delete(timerId);
      logger.warn(`⏰ [${id}] Timeout de QR Code`);
      this.attemptReconnection(id, 'QR timeout');
    }, CONNECTION_CONFIG.QR_GENERATION_TIMEOUT));
  }

  private startStabilityTimer(id: number): void {
    const timerId = `stability-${id}`;
    this.timers.set(timerId, setTimeout(() => {
      this.timers.delete(timerId);
      const connection = this.connections.get(id);
      if (connection && connection.status === ConnectionStatus.CONNECTED) {
        connection.isStable = true;
        logger.info(`🟢 [${id}] Conexão estabilizada`);
      }
    }, CONNECTION_CONFIG.STABILITY_TIMEOUT));
  }

  private clearTimer(timerId: string): void {
    const timer = this.timers.get(timerId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(timerId);
    }
  }

  private clearTimers(id: number): void {
    const timerIds = Array.from(this.timers.keys()).filter(key => key.includes(`-${id}`));
    timerIds.forEach(timerId => this.clearTimer(timerId));
  }

  /**
   * LIMPEZA AUTOMÁTICA
   */
  private setupCleanupInterval(): void {
    this.cleanupInterval = setInterval(() => {
      this.performCleanup();
    }, CONNECTION_CONFIG.SESSION_CLEANUP_INTERVAL);
  }

  private performCleanup(): void {
    const now = Date.now();
    
    // Limpar webhooks antigos
    for (const [key, timestamp] of this.lastWebhookSent.entries()) {
      if (now - timestamp > CONNECTION_CONFIG.WEBHOOK_CACHE_TTL) {
        this.lastWebhookSent.delete(key);
      }
    }
    
    // Limpar conexões inativas há muito tempo
    for (const [id, connection] of this.connections.entries()) {
      const inactiveTime = now - connection.lastUpdate.getTime();
      if (inactiveTime > CONNECTION_CONFIG.STATE_CACHE_TTL && 
          connection.status === ConnectionStatus.DISCONNECTED) {
        logger.info(`🧹 [${id}] Limpando conexão inativa: ${connection.name}`);
        this.cleanup(id);
      }
    }
  }

  /**
   * COLETA DE MÉTRICAS
   */
  private setupMetricsCollection(): void {
    setInterval(() => {
      this.collectMetrics();
    }, CONNECTION_CONFIG.HEALTH_CHECK_INTERVAL);
  }

  private collectMetrics(): void {
    const connections = this.getAllConnections();
    const metrics = {
      total: connections.length,
      connected: connections.filter(c => c.status === ConnectionStatus.CONNECTED).length,
      connecting: connections.filter(c => c.status === ConnectionStatus.CONNECTING).length,
      failed: connections.filter(c => c.status === ConnectionStatus.FAILED).length,
      stable: connections.filter(c => c.isStable).length
    };

    logger.info(`📊 Métricas: ${metrics.connected}/${metrics.total} conectadas, ${metrics.stable} estáveis`);
    this.emit('metrics', metrics);
  }

  /**
   * DESTRUIR GERENCIADOR
   */
  public destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
    }
    
    // Limpar todos os timers
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    
    this.timers.clear();
    this.connections.clear();
    this.lastWebhookSent.clear();
    this.removeAllListeners();
    
    logger.info('🛑 ConnectionManager destruído');
  }
}

// Instância singleton
export const connectionManager = new ConnectionManager(); 