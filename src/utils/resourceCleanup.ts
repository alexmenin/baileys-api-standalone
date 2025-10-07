/**
 * SISTEMA DE LIMPEZA GLOBAL DE RECURSOS
 * 
 * Previne vazamentos de memória através de limpeza automática
 * de caches, timers e recursos não utilizados
 */

import { logger } from './logger';
import { messageStore } from '../wbot';
import { connectionManager } from '../services/ConnectionManager';
import { emergencyTempCleanup, getTempFileStats } from './tempFileManager';

// **CONFIGURAÇÕES DE LIMPEZA OTIMIZADAS**
const CLEANUP_CONFIG = {
  MESSAGE_CACHE_TTL: 20 * 60 * 1000, // 20 minutos (reduzido)
  MESSAGE_CACHE_MAX_SIZE: 5000, // 5000 mensagens (reduzido)
  CLEANUP_INTERVAL: 10 * 60 * 1000, // 10 minutos (mais frequente)
  MEMORY_CHECK_INTERVAL: 3 * 60 * 1000, // 3 minutos (mais frequente)
  MAX_MEMORY_USAGE_MB: 400, // 400MB (reduzido para dar margem)
  CRITICAL_MEMORY_USAGE_MB: 450, // Limite crítico
  TEMP_FILES_CHECK_INTERVAL: 2 * 60 * 1000, // 2 minutos para arquivos temp
};

// **TIMERS GLOBAIS**
let cleanupInterval: NodeJS.Timeout | null = null;
let memoryCheckInterval: NodeJS.Timeout | null = null;

// **ESTATÍSTICAS DE LIMPEZA EXPANDIDAS**
interface CleanupStats {
  messagesRemoved: number;
  cacheSize: number;
  memoryUsageMB: number;
  tempFilesCount: number;
  tempFilesSizeMB: number;
  lastCleanup: Date;
  cleanupType: 'normal' | 'aggressive' | 'emergency';
}

let cleanupStats: CleanupStats = {
  messagesRemoved: 0,
  cacheSize: 0,
  memoryUsageMB: 0,
  tempFilesCount: 0,
  tempFilesSizeMB: 0,
  lastCleanup: new Date(),
  cleanupType: 'normal'
};

/**
 * LIMPEZA DO CACHE DE MENSAGENS
 */
export const cleanupMessageCache = (): CleanupStats => {
  const now = Date.now();
  const messagesToDelete: string[] = [];
  let removedCount = 0;

  try {
    // **LIMPEZA POR TTL (Time To Live)**
    for (const [key, value] of messageStore.entries()) {
      const messageTime = value?.messageTimestamp || value?.timestamp || Date.now();
      const age = now - (typeof messageTime === 'number' ? messageTime * 1000 : messageTime);
      
      if (age > CLEANUP_CONFIG.MESSAGE_CACHE_TTL) {
        messagesToDelete.push(key);
      }
    }

    // **LIMPEZA POR TAMANHO MÁXIMO**
    const currentSize = messageStore.size;
    if (currentSize > CLEANUP_CONFIG.MESSAGE_CACHE_MAX_SIZE) {
      const entries = Array.from(messageStore.entries());
      entries.sort((a, b) => {
        const timeA = a[1]?.messageTimestamp || a[1]?.timestamp || 0;
        const timeB = b[1]?.messageTimestamp || b[1]?.timestamp || 0;
        return timeA - timeB;
      });
      
      const excessCount = currentSize - CLEANUP_CONFIG.MESSAGE_CACHE_MAX_SIZE;
      for (let i = 0; i < excessCount; i++) {
        const keyToDelete = entries[i][0];
        if (!messagesToDelete.includes(keyToDelete)) {
          messagesToDelete.push(keyToDelete);
        }
      }
    }

    // **EXECUTAR REMOÇÃO**
    messagesToDelete.forEach(key => {
      messageStore.delete(key);
      removedCount++;
    });

    // **OBTER ESTATÍSTICAS DE ARQUIVOS TEMPORÁRIOS**
    const tempStats = getTempFileStats();
    
    // **ATUALIZAR ESTATÍSTICAS**
    cleanupStats = {
      messagesRemoved: removedCount,
      cacheSize: messageStore.size,
      memoryUsageMB: getMemoryUsage(),
      tempFilesCount: tempStats.fileCount,
      tempFilesSizeMB: tempStats.totalSizeMB,
      lastCleanup: new Date(),
      cleanupType: 'normal'
    };

    if (removedCount > 0) {
      logger.info(`🧹 Cache limpo: ${removedCount} mensagens removidas. Tamanho atual: ${messageStore.size}`);
    }

    return cleanupStats;
  } catch (error) {
    logger.error('❌ Erro na limpeza do cache de mensagens:', error);
    return cleanupStats;
  }
};

/**
 * VERIFICAÇÃO DE USO DE MEMÓRIA
 */
const getMemoryUsage = (): number => {
  try {
    const memUsage = process.memoryUsage();
    return Math.round(memUsage.heapUsed / 1024 / 1024); // MB
  } catch (error) {
    logger.error('❌ Erro ao verificar uso de memória:', error);
    return 0;
  }
};

/**
 * VERIFICAÇÃO INTELIGENTE DE MEMÓRIA E RECURSOS
 */
const checkMemoryUsage = (): void => {
  try {
    const memoryUsageMB = getMemoryUsage();
    const tempStats = getTempFileStats();
    
    // **VERIFICAÇÃO DE LIMITE CRÍTICO**
    if (memoryUsageMB > CLEANUP_CONFIG.CRITICAL_MEMORY_USAGE_MB) {
      logger.error(`🚨 MEMÓRIA CRÍTICA: ${memoryUsageMB}MB (limite crítico: ${CLEANUP_CONFIG.CRITICAL_MEMORY_USAGE_MB}MB)`);
      performEmergencyCleanup();
      return;
    }
    
    // **VERIFICAÇÃO DE LIMITE NORMAL**
    if (memoryUsageMB > CLEANUP_CONFIG.MAX_MEMORY_USAGE_MB) {
      logger.warn(`⚠️ Alto uso de memória: ${memoryUsageMB}MB (limite: ${CLEANUP_CONFIG.MAX_MEMORY_USAGE_MB}MB)`);
      performAggressiveCleanup();
      return;
    }
    
    // **VERIFICAÇÃO DE ARQUIVOS TEMPORÁRIOS**
    if (tempStats.fileCount > 20 || tempStats.totalSizeMB > 50) {
      logger.warn(`⚠️ Muitos arquivos temporários: ${tempStats.fileCount} arquivos, ${tempStats.totalSizeMB.toFixed(2)}MB`);
      // O sistema de tempFileManager já cuida da limpeza automática
    }
    
    // **LOG DE STATUS NORMAL**
    if (memoryUsageMB > CLEANUP_CONFIG.MAX_MEMORY_USAGE_MB * 0.8) {
      logger.info(`📊 Uso de memória: ${memoryUsageMB}MB, Arquivos temp: ${tempStats.fileCount} (${tempStats.totalSizeMB.toFixed(2)}MB)`);
    }
    
  } catch (error) {
    logger.error('❌ Erro na verificação de memória:', error);
  }
};

/**
 * LIMPEZA AGRESSIVA PARA ALTO USO DE MEMÓRIA
 */
const performAggressiveCleanup = (): void => {
  logger.warn('🧹 Executando limpeza agressiva...');
  
  try {
    // Limpar cache de mensagens de forma mais agressiva
    const now = Date.now();
    const aggressiveTTL = 10 * 60 * 1000; // 10 minutos apenas
    const messagesToDelete: string[] = [];
    
    for (const [key, value] of messageStore.entries()) {
      const messageTime = value?.messageTimestamp || value?.timestamp || Date.now();
      const age = now - (typeof messageTime === 'number' ? messageTime * 1000 : messageTime);
      
      if (age > aggressiveTTL) {
        messagesToDelete.push(key);
      }
    }
    
    // Remover mensagens antigas
    messagesToDelete.forEach(key => messageStore.delete(key));
    
    // Forçar garbage collection
    if (global.gc) {
      global.gc();
      logger.info('🗑️ Garbage collection forçado');
    }
    
    cleanupStats.cleanupType = 'aggressive';
    logger.warn(`🧹 Limpeza agressiva concluída: ${messagesToDelete.length} mensagens removidas`);
    
  } catch (error) {
    logger.error('❌ Erro na limpeza agressiva:', error);
  }
};

/**
 * LIMPEZA DE EMERGÊNCIA PARA MEMÓRIA CRÍTICA
 */
const performEmergencyCleanup = (): void => {
  logger.error('🚨 EXECUTANDO LIMPEZA DE EMERGÊNCIA!');
  
  try {
    // Limpar TODO o cache de mensagens
    const initialSize = messageStore.size;
    messageStore.clear();
    
    // Limpeza de emergência dos arquivos temporários
    emergencyTempCleanup();
    
    // Forçar garbage collection múltiplas vezes
    if (global.gc) {
      for (let i = 0; i < 3; i++) {
        global.gc();
      }
      logger.error('🗑️ Garbage collection de emergência executado 3x');
    }
    
    cleanupStats.cleanupType = 'emergency';
    logger.error(`🚨 LIMPEZA DE EMERGÊNCIA CONCLUÍDA: ${initialSize} mensagens + arquivos temporários removidos`);
    
  } catch (error) {
    logger.error('❌ Erro na limpeza de emergência:', error);
  }
};

/**
 * LIMPEZA COMPLETA DE RECURSOS OTIMIZADA
 */
export const performFullCleanup = (): CleanupStats => {
  logger.info('🧹 Iniciando limpeza completa de recursos...');
  
  try {
    // 1. Limpar cache de mensagens
    const stats = cleanupMessageCache();
    
    // 2. Verificar uso de memória e recursos
    checkMemoryUsage();
    
    // 3. Obter estatísticas atualizadas
    const tempStats = getTempFileStats();
    const memoryUsage = getMemoryUsage();
    
    // 4. Log detalhado de estatísticas
    logger.info(`📊 Limpeza concluída:`);
    logger.info(`   - Mensagens removidas: ${stats.messagesRemoved}`);
    logger.info(`   - Cache atual: ${stats.cacheSize} mensagens`);
    logger.info(`   - Memória: ${memoryUsage}MB`);
    logger.info(`   - Arquivos temp: ${tempStats.fileCount} (${tempStats.totalSizeMB.toFixed(2)}MB)`);
    logger.info(`   - Tipo de limpeza: ${cleanupStats.cleanupType}`);
    
    return stats;
  } catch (error) {
    logger.error('❌ Erro na limpeza completa:', error);
    return cleanupStats;
  }
};

/**
 * INICIALIZAR SISTEMA DE LIMPEZA
 */
export const initializeResourceCleanup = (): void => {
  try {
    // Parar intervalos existentes
    stopResourceCleanup();
    
    // **LIMPEZA PERIÓDICA**
    cleanupInterval = setInterval(() => {
      performFullCleanup();
    }, CLEANUP_CONFIG.CLEANUP_INTERVAL);
    
    // **VERIFICAÇÃO DE MEMÓRIA**
    memoryCheckInterval = setInterval(() => {
      checkMemoryUsage();
    }, CLEANUP_CONFIG.MEMORY_CHECK_INTERVAL);
    
    logger.info(`🚀 Sistema de limpeza inicializado - Intervalo: ${CLEANUP_CONFIG.CLEANUP_INTERVAL / 1000}s`);
    
    // Executar limpeza inicial
    setTimeout(() => {
      performFullCleanup();
    }, 5000); // 5 segundos após inicialização
    
  } catch (error) {
    logger.error('❌ Erro ao inicializar sistema de limpeza:', error);
  }
};

/**
 * PARAR SISTEMA DE LIMPEZA
 */
export const stopResourceCleanup = (): void => {
  try {
    if (cleanupInterval) {
      clearInterval(cleanupInterval);
      cleanupInterval = null;
    }
    
    if (memoryCheckInterval) {
      clearInterval(memoryCheckInterval);
      memoryCheckInterval = null;
    }
    
    logger.info('🛑 Sistema de limpeza parado');
  } catch (error) {
    logger.error('❌ Erro ao parar sistema de limpeza:', error);
  }
};

/**
 * OBTER ESTATÍSTICAS DE LIMPEZA
 */
export const getCleanupStats = (): CleanupStats => {
  return {
    ...cleanupStats,
    cacheSize: messageStore.size,
    memoryUsageMB: getMemoryUsage()
  };
};

/**
 * LIMPEZA DE EMERGÊNCIA PÚBLICA
 * Para ser usada em situações críticas de memória
 */
export const emergencyCleanup = (): void => {
  performEmergencyCleanup();
};

// **TRATAMENTO DE SINAIS DO SISTEMA**
process.on('SIGTERM', () => {
  logger.info('📡 SIGTERM recebido - Executando limpeza final...');
  stopResourceCleanup();
  performFullCleanup();
});

process.on('SIGINT', () => {
  logger.info('📡 SIGINT recebido - Executando limpeza final...');
  stopResourceCleanup();
  performFullCleanup();
});

// **TRATAMENTO DE ERROS NÃO CAPTURADOS**
process.on('uncaughtException', (error) => {
  logger.error('❌ Erro não capturado:', error);
  emergencyCleanup();
});

process.on('unhandledRejection', (reason, promise) => {
  logger.error('❌ Promise rejeitada não tratada:', reason);
  emergencyCleanup();
});