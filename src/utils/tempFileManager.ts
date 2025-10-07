/**
 * GERENCIADOR DE ARQUIVOS TEMPORÁRIOS OTIMIZADO
 * 
 * Sistema inteligente para gerenciar arquivos temporários sem sobrecarregar a memória
 * - Limpeza automática baseada em TTL
 * - Monitoramento de espaço em disco
 * - Prevenção de vazamentos de arquivos
 * - Organização por tipo de arquivo
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { logger } from './logger';

// **CONFIGURAÇÕES DO GERENCIADOR**
const TEMP_CONFIG = {
  BASE_TEMP_DIR: path.join(process.cwd(), 'temp'),
  SUBDIRS: {
    UPLOADS: 'uploads',
    AUDIO: 'audio',
    IMAGES: 'images',
    VIDEOS: 'videos',
    DOCUMENTS: 'documents',
    CONVERTED: 'converted'
  },
  FILE_TTL: {
    UPLOAD: 10 * 60 * 1000,      // 10 minutos para uploads
    CONVERTED: 5 * 60 * 1000,    // 5 minutos para arquivos convertidos
    PROCESSING: 2 * 60 * 1000,   // 2 minutos para arquivos em processamento
  },
  CLEANUP_INTERVAL: 2 * 60 * 1000,   // Limpeza a cada 2 minutos
  MAX_DISK_USAGE_MB: 100,            // Máximo 100MB em temp
  MAX_FILES_PER_DIR: 50,             // Máximo 50 arquivos por diretório
};

// **INTERFACE PARA TRACKING DE ARQUIVOS**
interface TempFileInfo {
  filePath: string;
  createdAt: number;
  type: 'upload' | 'converted' | 'processing';
  size: number;
  originalName?: string;
}

// **REGISTRY DE ARQUIVOS TEMPORÁRIOS**
class TempFileRegistry {
  private files: Map<string, TempFileInfo> = new Map();
  private cleanupInterval: NodeJS.Timeout | null = null;

  constructor() {
    this.initializeDirectories();
    this.startCleanupScheduler();
  }

  /**
   * Inicializar estrutura de diretórios
   */
  private initializeDirectories(): void {
    try {
      // Criar diretório base
      if (!fs.existsSync(TEMP_CONFIG.BASE_TEMP_DIR)) {
        fs.mkdirSync(TEMP_CONFIG.BASE_TEMP_DIR, { recursive: true });
      }

      // Criar subdiretórios
      Object.values(TEMP_CONFIG.SUBDIRS).forEach(subdir => {
        const fullPath = path.join(TEMP_CONFIG.BASE_TEMP_DIR, subdir);
        if (!fs.existsSync(fullPath)) {
          fs.mkdirSync(fullPath, { recursive: true });
        }
      });

      logger.info('📁 Estrutura de diretórios temporários inicializada');
    } catch (error) {
      logger.error('❌ Erro ao inicializar diretórios temporários:', error);
    }
  }

  /**
   * Registrar arquivo temporário
   */
  registerFile(filePath: string, type: TempFileInfo['type'], originalName?: string): string {
    try {
      const stats = fs.statSync(filePath);
      const fileId = crypto.randomUUID();
      
      const fileInfo: TempFileInfo = {
        filePath,
        createdAt: Date.now(),
        type,
        size: stats.size,
        originalName
      };

      this.files.set(fileId, fileInfo);
      
      logger.debug(`📝 Arquivo temporário registrado: ${fileId} (${path.basename(filePath)})`);
      return fileId;
    } catch (error) {
      logger.error('❌ Erro ao registrar arquivo temporário:', error);
      return '';
    }
  }

  /**
   * Remover arquivo específico
   */
  removeFile(fileId: string): boolean {
    try {
      const fileInfo = this.files.get(fileId);
      if (!fileInfo) {
        return false;
      }

      if (fs.existsSync(fileInfo.filePath)) {
        fs.unlinkSync(fileInfo.filePath);
        logger.debug(`🗑️ Arquivo temporário removido: ${path.basename(fileInfo.filePath)}`);
      }

      this.files.delete(fileId);
      return true;
    } catch (error) {
      logger.warn(`⚠️ Erro ao remover arquivo temporário ${fileId}:`, error);
      return false;
    }
  }

  /**
   * Limpeza automática baseada em TTL
   */
  private performCleanup(): void {
    const now = Date.now();
    let removedCount = 0;
    let freedSpace = 0;

    for (const [fileId, fileInfo] of this.files.entries()) {
      const age = now - fileInfo.createdAt;
      const ttl = TEMP_CONFIG.FILE_TTL[fileInfo.type.toUpperCase() as keyof typeof TEMP_CONFIG.FILE_TTL] || TEMP_CONFIG.FILE_TTL.PROCESSING;

      if (age > ttl) {
        if (this.removeFile(fileId)) {
          removedCount++;
          freedSpace += fileInfo.size;
        }
      }
    }

    if (removedCount > 0) {
      logger.info(`🧹 Limpeza automática: ${removedCount} arquivos removidos, ${Math.round(freedSpace / 1024)}KB liberados`);
    }
  }

  /**
   * Limpeza forçada por limite de espaço
   */
  private performSpaceCleanup(): void {
    const totalSize = Array.from(this.files.values()).reduce((sum, file) => sum + file.size, 0);
    const totalSizeMB = totalSize / (1024 * 1024);

    if (totalSizeMB > TEMP_CONFIG.MAX_DISK_USAGE_MB) {
      logger.warn(`⚠️ Limite de espaço excedido: ${totalSizeMB.toFixed(2)}MB. Iniciando limpeza forçada...`);
      
      // Ordenar por idade (mais antigos primeiro)
      const sortedFiles = Array.from(this.files.entries())
        .sort(([, a], [, b]) => a.createdAt - b.createdAt);

      let removedSize = 0;
      let removedCount = 0;

      for (const [fileId, fileInfo] of sortedFiles) {
        if (this.removeFile(fileId)) {
          removedSize += fileInfo.size;
          removedCount++;
        }

        // Parar quando atingir 70% do limite
        if (removedSize / (1024 * 1024) >= TEMP_CONFIG.MAX_DISK_USAGE_MB * 0.3) {
          break;
        }
      }

      logger.warn(`🚨 Limpeza forçada concluída: ${removedCount} arquivos, ${Math.round(removedSize / 1024)}KB liberados`);
    }
  }

  /**
   * Iniciar agendador de limpeza
   */
  private startCleanupScheduler(): void {
    this.cleanupInterval = setInterval(() => {
      this.performCleanup();
      this.performSpaceCleanup();
    }, TEMP_CONFIG.CLEANUP_INTERVAL);

    logger.info(`🕐 Agendador de limpeza iniciado (intervalo: ${TEMP_CONFIG.CLEANUP_INTERVAL / 1000}s)`);
  }

  /**
   * Parar agendador de limpeza
   */
  stopCleanupScheduler(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
      logger.info('🛑 Agendador de limpeza parado');
    }
  }

  /**
   * Limpeza completa (emergência)
   */
  emergencyCleanup(): void {
    logger.warn('🚨 Executando limpeza de emergência de arquivos temporários...');
    
    let removedCount = 0;
    for (const fileId of this.files.keys()) {
      if (this.removeFile(fileId)) {
        removedCount++;
      }
    }

    logger.warn(`🚨 Limpeza de emergência concluída: ${removedCount} arquivos removidos`);
  }

  /**
   * Obter estatísticas
   */
  getStats(): { fileCount: number; totalSizeMB: number; oldestFileAge: number } {
    const files = Array.from(this.files.values());
    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    const now = Date.now();
    const oldestFile = files.reduce((oldest, file) => 
      file.createdAt < oldest ? file.createdAt : oldest, now
    );

    return {
      fileCount: files.length,
      totalSizeMB: totalSize / (1024 * 1024),
      oldestFileAge: now - oldestFile
    };
  }
}

// **INSTÂNCIA SINGLETON**
const tempFileRegistry = new TempFileRegistry();

// **FUNÇÕES UTILITÁRIAS EXPORTADAS**

/**
 * Criar arquivo temporário em diretório específico
 */
export const createTempFile = (subdir: keyof typeof TEMP_CONFIG.SUBDIRS, extension: string = ''): string => {
  const timestamp = Date.now();
  const random = crypto.randomBytes(8).toString('hex');
  const filename = `temp_${timestamp}_${random}${extension}`;
  const fullPath = path.join(TEMP_CONFIG.BASE_TEMP_DIR, TEMP_CONFIG.SUBDIRS[subdir], filename);
  
  return fullPath;
};

/**
 * Registrar arquivo para limpeza automática
 */
export const registerTempFile = (filePath: string, type: TempFileInfo['type'], originalName?: string): string => {
  return tempFileRegistry.registerFile(filePath, type, originalName);
};

/**
 * Remover arquivo temporário específico
 */
export const removeTempFile = (fileId: string): boolean => {
  return tempFileRegistry.removeFile(fileId);
};

/**
 * Obter caminho do diretório temporário
 */
export const getTempDir = (subdir?: keyof typeof TEMP_CONFIG.SUBDIRS): string => {
  if (subdir) {
    return path.join(TEMP_CONFIG.BASE_TEMP_DIR, TEMP_CONFIG.SUBDIRS[subdir]);
  }
  return TEMP_CONFIG.BASE_TEMP_DIR;
};

/**
 * Limpeza de emergência
 */
export const emergencyTempCleanup = (): void => {
  tempFileRegistry.emergencyCleanup();
};

/**
 * Obter estatísticas dos arquivos temporários
 */
export const getTempFileStats = () => {
  return tempFileRegistry.getStats();
};

/**
 * Inicializar sistema de gerenciamento de arquivos temporários
 */
export const initializeTempFileManager = (): void => {
  // O sistema já é inicializado automaticamente no constructor
  // Esta função existe para compatibilidade com o padrão de inicialização
  logger.info('📁 Sistema de gerenciamento de arquivos temporários pronto');
};

/**
 * Parar sistema de limpeza
 */
export const stopTempFileManager = (): void => {
  tempFileRegistry.stopCleanupScheduler();
};

// **HANDLERS DE PROCESSO**
process.on('SIGTERM', () => {
  logger.info('📡 SIGTERM recebido - Parando gerenciador de arquivos temporários...');
  stopTempFileManager();
});

process.on('SIGINT', () => {
  logger.info('📡 SIGINT recebido - Parando gerenciador de arquivos temporários...');
  stopTempFileManager();
});

process.on('uncaughtException', () => {
  emergencyTempCleanup();
});

process.on('unhandledRejection', () => {
  emergencyTempCleanup();
});

export default tempFileRegistry;