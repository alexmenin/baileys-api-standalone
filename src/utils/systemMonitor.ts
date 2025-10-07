/**
 * MONITOR DE SISTEMA OTIMIZADO
 * Monitora uso de memória, arquivos temporários e performance
 */

import { logger } from './logger';
import { getTempFileStats, emergencyTempCleanup } from './tempFileManager';
import { performFullCleanup, emergencyCleanup } from './resourceCleanup';
import { messageStore } from '../wbot';
import fs from 'fs';
import path from 'path';

// **CONFIGURAÇÕES DE MONITORAMENTO**
const MONITOR_CONFIG = {
  CHECK_INTERVAL: 30 * 1000, // 30 segundos
  LOG_INTERVAL: 5 * 60 * 1000, // 5 minutos para logs detalhados
  MEMORY_WARNING_THRESHOLD: 300, // MB
  MEMORY_CRITICAL_THRESHOLD: 400, // MB
  TEMP_FILES_WARNING: 15,
  TEMP_FILES_CRITICAL: 25,
  TEMP_SIZE_WARNING_MB: 30,
  TEMP_SIZE_CRITICAL_MB: 50,
};

// **INTERFACE DE ESTATÍSTICAS**
interface SystemStats {
  timestamp: Date;
  memory: {
    usedMB: number;
    heapUsedMB: number;
    heapTotalMB: number;
    externalMB: number;
    rss: number;
  };
  tempFiles: {
    count: number;
    sizeMB: number;
    oldestFileAge: number;
  };
  messageCache: {
    size: number;
  };
  alerts: string[];
}

// **CLASSE DE MONITORAMENTO**
class SystemMonitor {
  private monitorInterval: NodeJS.Timeout | null = null;
  private logInterval: NodeJS.Timeout | null = null;
  private isRunning = false;
  private statsHistory: SystemStats[] = [];
  private readonly maxHistorySize = 100;

  /**
   * Iniciar monitoramento
   */
  start(): void {
    if (this.isRunning) {
      logger.warn('⚠️ Monitor de sistema já está em execução');
      return;
    }

    this.isRunning = true;
    logger.info('📊 Iniciando monitor de sistema...');

    // Verificação rápida a cada 30 segundos
    this.monitorInterval = setInterval(() => {
      this.performQuickCheck();
    }, MONITOR_CONFIG.CHECK_INTERVAL);

    // Log detalhado a cada 5 minutos
    this.logInterval = setInterval(() => {
      this.performDetailedLog();
    }, MONITOR_CONFIG.LOG_INTERVAL);

    // Log inicial
    this.performDetailedLog();
  }

  /**
   * Parar monitoramento
   */
  stop(): void {
    if (!this.isRunning) return;

    this.isRunning = false;
    
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }

    if (this.logInterval) {
      clearInterval(this.logInterval);
      this.logInterval = null;
    }

    logger.info('📊 Monitor de sistema parado');
  }

  /**
   * Verificação rápida (sem logs detalhados)
   */
  private performQuickCheck(): void {
    try {
      const stats = this.collectStats();
      
      // Verificar alertas críticos
      if (stats.alerts.length > 0) {
        const criticalAlerts = stats.alerts.filter(alert => 
          alert.includes('CRÍTICO') || alert.includes('EMERGÊNCIA')
        );
        
        if (criticalAlerts.length > 0) {
          logger.error('🚨 ALERTAS CRÍTICOS DETECTADOS:');
          criticalAlerts.forEach(alert => logger.error(`   - ${alert}`));
          this.handleCriticalSituation(stats);
        }
      }
      
      // Manter histórico limitado
      this.addToHistory(stats);
      
    } catch (error) {
      logger.error('❌ Erro na verificação rápida do sistema:', error);
    }
  }

  /**
   * Log detalhado do sistema
   */
  private performDetailedLog(): void {
    try {
      const stats = this.collectStats();
      
      logger.info('📊 === STATUS DO SISTEMA ===');
      logger.info(`   💾 Memória: ${stats.memory.usedMB}MB (Heap: ${stats.memory.heapUsedMB}MB/${stats.memory.heapTotalMB}MB)`);
      logger.info(`   📁 Arquivos temp: ${stats.tempFiles.count} arquivos (${stats.tempFiles.sizeMB.toFixed(2)}MB)`);
      logger.info(`   💬 Cache mensagens: ${stats.messageCache.size} mensagens`);
      
      if (stats.alerts.length > 0) {
        logger.warn('⚠️ ALERTAS ATIVOS:');
        stats.alerts.forEach(alert => logger.warn(`   - ${alert}`));
      } else {
        logger.info('✅ Sistema operando normalmente');
      }
      
      logger.info('📊 === FIM STATUS ===');
      
    } catch (error) {
      logger.error('❌ Erro no log detalhado do sistema:', error);
    }
  }

  /**
   * Coletar estatísticas do sistema
   */
  private collectStats(): SystemStats {
    const memUsage = process.memoryUsage();
    const tempStats = getTempFileStats();
    const alerts: string[] = [];

    // Converter bytes para MB
    const memory = {
      usedMB: Math.round(memUsage.rss / 1024 / 1024),
      heapUsedMB: Math.round(memUsage.heapUsed / 1024 / 1024),
      heapTotalMB: Math.round(memUsage.heapTotal / 1024 / 1024),
      externalMB: Math.round(memUsage.external / 1024 / 1024),
      rss: memUsage.rss
    };

    // **VERIFICAR ALERTAS DE MEMÓRIA**
    if (memory.usedMB >= MONITOR_CONFIG.MEMORY_CRITICAL_THRESHOLD) {
      alerts.push(`MEMÓRIA CRÍTICA: ${memory.usedMB}MB (limite: ${MONITOR_CONFIG.MEMORY_CRITICAL_THRESHOLD}MB)`);
    } else if (memory.usedMB >= MONITOR_CONFIG.MEMORY_WARNING_THRESHOLD) {
      alerts.push(`Memória alta: ${memory.usedMB}MB (aviso: ${MONITOR_CONFIG.MEMORY_WARNING_THRESHOLD}MB)`);
    }

    // **VERIFICAR ALERTAS DE ARQUIVOS TEMPORÁRIOS**
    if (tempStats.fileCount >= MONITOR_CONFIG.TEMP_FILES_CRITICAL) {
      alerts.push(`ARQUIVOS TEMP CRÍTICOS: ${tempStats.fileCount} arquivos (limite: ${MONITOR_CONFIG.TEMP_FILES_CRITICAL})`);
    } else if (tempStats.fileCount >= MONITOR_CONFIG.TEMP_FILES_WARNING) {
      alerts.push(`Muitos arquivos temp: ${tempStats.fileCount} arquivos (aviso: ${MONITOR_CONFIG.TEMP_FILES_WARNING})`);
    }

    if (tempStats.totalSizeMB >= MONITOR_CONFIG.TEMP_SIZE_CRITICAL_MB) {
      alerts.push(`TAMANHO TEMP CRÍTICO: ${tempStats.totalSizeMB.toFixed(2)}MB (limite: ${MONITOR_CONFIG.TEMP_SIZE_CRITICAL_MB}MB)`);
    } else if (tempStats.totalSizeMB >= MONITOR_CONFIG.TEMP_SIZE_WARNING_MB) {
      alerts.push(`Tamanho temp alto: ${tempStats.totalSizeMB.toFixed(2)}MB (aviso: ${MONITOR_CONFIG.TEMP_SIZE_WARNING_MB}MB)`);
    }

    return {
      timestamp: new Date(),
      memory,
      tempFiles: {
        count: tempStats.fileCount,
        sizeMB: tempStats.totalSizeMB,
        oldestFileAge: tempStats.oldestFileAge
      },
      messageCache: {
        size: messageStore.size
      },
      alerts
    };
  }

  /**
   * Lidar com situação crítica
   */
  private handleCriticalSituation(stats: SystemStats): void {
    logger.error('🚨 EXECUTANDO AÇÕES DE EMERGÊNCIA...');
    
    try {
      // 1. Limpeza de emergência de arquivos temporários
      if (stats.tempFiles.count >= MONITOR_CONFIG.TEMP_FILES_CRITICAL || 
          stats.tempFiles.sizeMB >= MONITOR_CONFIG.TEMP_SIZE_CRITICAL_MB) {
        emergencyTempCleanup();
      }
      
      // 2. Limpeza de emergência de memória
      if (stats.memory.usedMB >= MONITOR_CONFIG.MEMORY_CRITICAL_THRESHOLD) {
        emergencyCleanup();
      }
      
      // 3. Forçar garbage collection
      if (global.gc) {
        global.gc();
        logger.error('🗑️ Garbage collection de emergência executado');
      }
      
      logger.error('🚨 Ações de emergência concluídas');
      
    } catch (error) {
      logger.error('❌ Erro nas ações de emergência:', error);
    }
  }

  /**
   * Adicionar ao histórico
   */
  private addToHistory(stats: SystemStats): void {
    this.statsHistory.push(stats);
    
    // Manter apenas os últimos registros
    if (this.statsHistory.length > this.maxHistorySize) {
      this.statsHistory = this.statsHistory.slice(-this.maxHistorySize);
    }
  }

  /**
   * Obter estatísticas atuais
   */
  getCurrentStats(): SystemStats | null {
    if (this.statsHistory.length === 0) {
      return this.collectStats();
    }
    return this.statsHistory[this.statsHistory.length - 1];
  }

  /**
   * Obter histórico de estatísticas
   */
  getStatsHistory(): SystemStats[] {
    return [...this.statsHistory];
  }

  /**
   * Verificar se está rodando
   */
  isMonitorRunning(): boolean {
    return this.isRunning;
  }
}

// **INSTÂNCIA SINGLETON**
const systemMonitor = new SystemMonitor();

// **FUNÇÕES EXPORTADAS**
export const startSystemMonitor = (): void => {
  systemMonitor.start();
};

export const stopSystemMonitor = (): void => {
  systemMonitor.stop();
};

export const getSystemStats = (): SystemStats | null => {
  return systemMonitor.getCurrentStats();
};

export const getSystemHistory = (): SystemStats[] => {
  return systemMonitor.getStatsHistory();
};

export const isSystemMonitorRunning = (): boolean => {
  return systemMonitor.isMonitorRunning();
};

export default systemMonitor;