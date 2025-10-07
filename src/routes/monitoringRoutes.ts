/**
 * ROTAS DE MONITORAMENTO E ESTATÍSTICAS
 * 
 * Endpoints para verificar saúde do sistema, uso de recursos
 * e estatísticas de limpeza
 */

import { Router, Request, Response } from 'express';
import { authMiddleware } from '../middleware/authMiddleware';
import { getCleanupStats, performFullCleanup, emergencyCleanup } from '../utils/resourceCleanup';
import { connectionManager } from '../services/ConnectionManager';
import { messageStore } from '../wbot';
import { logger } from '../utils/logger';

const router = Router();

/**
 * ESTATÍSTICAS GERAIS DO SISTEMA
 */
router.get('/stats', authMiddleware, async (req: Request, res: Response) => {
  try {
    const memUsage = process.memoryUsage();
    const uptime = process.uptime();
    const cleanupStats = getCleanupStats();
    const connections = connectionManager.getAllConnections();
    
    const stats = {
      system: {
        uptime: Math.floor(uptime),
        uptimeFormatted: formatUptime(uptime),
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch
      },
      memory: {
        heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024), // MB
        heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024), // MB
        external: Math.round(memUsage.external / 1024 / 1024), // MB
        rss: Math.round(memUsage.rss / 1024 / 1024) // MB
      },
      cache: {
        messageStoreSize: messageStore.size,
        lastCleanup: cleanupStats.lastCleanup,
        messagesRemovedLastCleanup: cleanupStats.messagesRemoved
      },
      connections: {
        total: connections.length,
        connected: connections.filter(c => c.status === 'CONNECTED').length,
        connecting: connections.filter(c => c.status === 'CONNECTING').length,
        disconnected: connections.filter(c => c.status === 'DISCONNECTED').length,
        failed: connections.filter(c => c.status === 'FAILED').length
      },
      timestamp: new Date().toISOString()
    };
    
    res.json({
      success: true,
      data: stats
    });
    
  } catch (error) {
    logger.error('❌ Erro ao obter estatísticas:', error);
    res.status(500).json({
      success: false,
      error: 'Erro interno do servidor'
    });
  }
});

/**
 * ESTATÍSTICAS DE LIMPEZA
 */
router.get('/cleanup-stats', authMiddleware, async (req: Request, res: Response) => {
  try {
    const stats = getCleanupStats();
    
    res.json({
      success: true,
      data: stats
    });
    
  } catch (error) {
    logger.error('❌ Erro ao obter estatísticas de limpeza:', error);
    res.status(500).json({
      success: false,
      error: 'Erro interno do servidor'
    });
  }
});

/**
 * FORÇAR LIMPEZA MANUAL
 */
router.post('/cleanup', authMiddleware, async (req: Request, res: Response) => {
  try {
    const stats = performFullCleanup();
    
    res.json({
      success: true,
      message: 'Limpeza executada com sucesso',
      data: stats
    });
    
  } catch (error) {
    logger.error('❌ Erro ao executar limpeza manual:', error);
    res.status(500).json({
      success: false,
      error: 'Erro interno do servidor'
    });
  }
});

/**
 * LIMPEZA DE EMERGÊNCIA
 */
router.post('/emergency-cleanup', authMiddleware, async (req: Request, res: Response) => {
  try {
    emergencyCleanup();
    
    res.json({
      success: true,
      message: 'Limpeza de emergência executada com sucesso'
    });
    
  } catch (error) {
    logger.error('❌ Erro ao executar limpeza de emergência:', error);
    res.status(500).json({
      success: false,
      error: 'Erro interno do servidor'
    });
  }
});

/**
 * HEALTH CHECK DETALHADO
 */
router.get('/health', async (req: Request, res: Response) => {
  try {
    const memUsage = process.memoryUsage();
    const heapUsedMB = Math.round(memUsage.heapUsed / 1024 / 1024);
    const connections = connectionManager.getAllConnections();
    const connectedCount = connections.filter(c => c.status === 'CONNECTED').length;
    
    const health = {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      memory: {
        heapUsedMB,
        status: heapUsedMB > 512 ? 'warning' : 'ok'
      },
      cache: {
        size: messageStore.size,
        status: messageStore.size > 10000 ? 'warning' : 'ok'
      },
      connections: {
        total: connections.length,
        connected: connectedCount,
        status: connectedCount > 0 ? 'ok' : 'warning'
      }
    };
    
    // Determinar status geral
    if (health.memory.status === 'warning' || 
        health.cache.status === 'warning') {
      health.status = 'warning';
    }
    
    const statusCode = health.status === 'healthy' ? 200 : 503;
    
    res.status(statusCode).json({
      success: true,
      data: health
    });
    
  } catch (error) {
    logger.error('❌ Erro no health check:', error);
    res.status(500).json({
      success: false,
      status: 'unhealthy',
      error: 'Erro interno do servidor'
    });
  }
});

/**
 * UTILITÁRIOS
 */
function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  
  if (days > 0) {
    return `${days}d ${hours}h ${minutes}m ${secs}s`;
  } else if (hours > 0) {
    return `${hours}h ${minutes}m ${secs}s`;
  } else if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  } else {
    return `${secs}s`;
  }
}

export default router;