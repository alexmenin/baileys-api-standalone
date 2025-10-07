import { Request, Response } from "express";
import { whatsAppVersionService, getLatestWhatsAppVersion } from "../services/WhatsAppVersionService";
import { logger } from "../utils/logger";
import AppError from "../errors/AppError";

/**
 * Controller para gerenciar versões do WhatsApp Web
 */
class WhatsAppVersionController {
  /**
   * Obtém informações sobre a versão atual do WhatsApp Web
   */
  public async getVersionInfo(req: Request, res: Response): Promise<Response> {
    try {
      const forceRefresh = req.query.refresh === 'true';
      
      logger.info(`📱 Obtendo informações de versão do WhatsApp Web (refresh: ${forceRefresh})`);
      
      const versionResult = await getLatestWhatsAppVersion(forceRefresh);
      const cacheInfo = whatsAppVersionService.getCacheInfo();
      
      const response = {
        success: true,
        data: {
          version: {
            array: versionResult.version,
            formatted: whatsAppVersionService.formatVersion(versionResult.version),
            isLatest: versionResult.isLatest,
            source: versionResult.source
          },
          cache: {
            cached: cacheInfo.cached,
            expiresIn: cacheInfo.expiresIn,
            expiresInMinutes: Math.round(cacheInfo.expiresIn / 60000)
          },
          error: versionResult.error ? {
            message: versionResult.error.message || 'Erro desconhecido',
            type: versionResult.error.constructor.name
          } : null,
          timestamp: new Date().toISOString()
        }
      };
      
      logger.info(`✅ Versão obtida: ${response.data.version.formatted} (${versionResult.source.toUpperCase()})`);
      
      return res.status(200).json(response);
      
    } catch (error) {
      logger.error('❌ Erro ao obter informações de versão:', error);
      
      return res.status(500).json({
        success: false,
        error: {
          message: 'Erro interno do servidor ao obter versão do WhatsApp',
          details: error instanceof Error ? error.message : 'Erro desconhecido'
        }
      });
    }
  }

  /**
   * Força a atualização da versão do WhatsApp Web
   */
  public async refreshVersion(req: Request, res: Response): Promise<Response> {
    try {
      logger.info('🔄 Forçando atualização da versão do WhatsApp Web...');
      
      // Limpa o cache primeiro
      whatsAppVersionService.clearCache();
      
      // Obtém a versão mais recente
      const versionResult = await getLatestWhatsAppVersion(true);
      
      const response = {
        success: true,
        message: 'Versão do WhatsApp Web atualizada com sucesso',
        data: {
          version: {
            array: versionResult.version,
            formatted: whatsAppVersionService.formatVersion(versionResult.version),
            isLatest: versionResult.isLatest,
            source: versionResult.source
          },
          refreshedAt: new Date().toISOString(),
          error: versionResult.error ? {
            message: versionResult.error.message || 'Erro desconhecido',
            type: versionResult.error.constructor.name
          } : null
        }
      };
      
      logger.info(`✅ Versão atualizada: ${response.data.version.formatted} (${versionResult.source.toUpperCase()})`);
      
      return res.status(200).json(response);
      
    } catch (error) {
      logger.error('❌ Erro ao atualizar versão:', error);
      
      return res.status(500).json({
        success: false,
        error: {
          message: 'Erro interno do servidor ao atualizar versão do WhatsApp',
          details: error instanceof Error ? error.message : 'Erro desconhecido'
        }
      });
    }
  }

  /**
   * Compara duas versões do WhatsApp Web
   */
  public async compareVersions(req: Request, res: Response): Promise<Response> {
    try {
      const { version1, version2 } = req.body;
      
      if (!version1 || !version2) {
        throw new AppError('Versões são obrigatórias para comparação', 400);
      }
      
      // Validar formato das versões
      const validateVersion = (version: any): version is [number, number, number] => {
        return Array.isArray(version) && 
               version.length === 3 && 
               version.every(v => typeof v === 'number');
      };
      
      if (!validateVersion(version1) || !validateVersion(version2)) {
        throw new AppError('Formato de versão inválido. Use [major, minor, patch]', 400);
      }
      
      const comparison = whatsAppVersionService.compareVersions(version1, version2);
      
      let result: string;
      if (comparison > 0) {
        result = 'version1 é mais recente que version2';
      } else if (comparison < 0) {
        result = 'version2 é mais recente que version1';
      } else {
        result = 'As versões são iguais';
      }
      
      const response = {
        success: true,
        data: {
          version1: {
            array: version1,
            formatted: whatsAppVersionService.formatVersion(version1)
          },
          version2: {
            array: version2,
            formatted: whatsAppVersionService.formatVersion(version2)
          },
          comparison: {
            numeric: comparison,
            result: result
          }
        }
      };
      
      logger.info(`🔍 Comparação de versões: ${response.data.comparison.result}`);
      
      return res.status(200).json(response);
      
    } catch (error) {
      logger.error('❌ Erro ao comparar versões:', error);
      
      if (error instanceof AppError) {
        return res.status(error.statusCode).json({
          success: false,
          error: {
            message: error.message
          }
        });
      }
      
      return res.status(500).json({
        success: false,
        error: {
          message: 'Erro interno do servidor ao comparar versões',
          details: error instanceof Error ? error.message : 'Erro desconhecido'
        }
      });
    }
  }

  /**
   * Obtém estatísticas do cache de versão
   */
  public async getCacheStats(req: Request, res: Response): Promise<Response> {
    try {
      const cacheInfo = whatsAppVersionService.getCacheInfo();
      
      const response = {
        success: true,
        data: {
          cache: {
            enabled: true,
            cached: cacheInfo.cached,
            expiresIn: cacheInfo.expiresIn,
            expiresInMinutes: Math.round(cacheInfo.expiresIn / 60000),
            version: cacheInfo.version ? {
              array: cacheInfo.version,
              formatted: whatsAppVersionService.formatVersion(cacheInfo.version)
            } : null
          },
          timestamp: new Date().toISOString()
        }
      };
      
      return res.status(200).json(response);
      
    } catch (error) {
      logger.error('❌ Erro ao obter estatísticas do cache:', error);
      
      return res.status(500).json({
        success: false,
        error: {
          message: 'Erro interno do servidor ao obter estatísticas do cache',
          details: error instanceof Error ? error.message : 'Erro desconhecido'
        }
      });
    }
  }

  /**
   * Limpa o cache de versão
   */
  public async clearCache(req: Request, res: Response): Promise<Response> {
    try {
      whatsAppVersionService.clearCache();
      
      logger.info('🗑️ Cache de versão limpo com sucesso');
      
      return res.status(200).json({
        success: true,
        message: 'Cache de versão limpo com sucesso',
        timestamp: new Date().toISOString()
      });
      
    } catch (error) {
      logger.error('❌ Erro ao limpar cache:', error);
      
      return res.status(500).json({
        success: false,
        error: {
          message: 'Erro interno do servidor ao limpar cache',
          details: error instanceof Error ? error.message : 'Erro desconhecido'
        }
      });
    }
  }
}

export default new WhatsAppVersionController();