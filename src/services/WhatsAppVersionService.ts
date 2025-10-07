import axios from 'axios';
import { logger } from '../utils/logger';
import { WAVersion } from '@itsukichan/baileys';

/**
 * Interface para a resposta da API do WPPConnect
 */
interface WPPConnectVersionResponse {
  version: string;
  clientRevision: number;
  releaseDate: string;
  isLatest: boolean;
}

/**
 * Interface para o resultado do serviço de versão
 */
interface VersionResult {
  version: WAVersion;
  isLatest: boolean;
  source: 'wppconnect' | 'baileys' | 'fallback';
  error?: any;
}

/**
 * Serviço para gerenciar versões do WhatsApp Web
 * Integra com WPPConnect para obter a versão mais recente
 */
class WhatsAppVersionService {
  private static instance: WhatsAppVersionService;
  private cachedVersion: VersionResult | null = null;
  private cacheExpiry: number = 0;
  private readonly CACHE_DURATION = 30 * 60 * 1000; // 30 minutos
  private readonly WPP_CONNECT_URL = 'https://wppconnect.io/pt-BR/whatsapp-versions/';
  private readonly WPP_CONNECT_API_URL = 'https://api.wppconnect.io/whatsapp-versions/latest';
  
  private constructor() {}

  /**
   * Singleton instance
   */
  public static getInstance(): WhatsAppVersionService {
    if (!WhatsAppVersionService.instance) {
      WhatsAppVersionService.instance = new WhatsAppVersionService();
    }
    return WhatsAppVersionService.instance;
  }

  /**
   * Busca a versão mais recente do WhatsApp Web do WPPConnect via scraping
   */
  private async fetchFromWPPConnect(): Promise<VersionResult> {
    try {
      logger.info('Buscando versão mais recente do WhatsApp Web via scraping WPPConnect...');
      
      // Scraping da página HTML
      const { data: htmlData } = await axios.get(this.WPP_CONNECT_URL, {
        timeout: 15000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
        }
      });

      // Regex para extrair a versão atual da página (busca por padrão 2.3000.xxxxxxxxxx)
      const versionRegex = /(2\.3000\.[0-9]{10,})/g;
      
      const versionMatches = htmlData.match(versionRegex);
      
      if (versionMatches && versionMatches.length > 0) {
        // Pega a versão mais recente (maior número de revisão)
        const versions = versionMatches.map(v => {
          const parts = v.split('.');
          return {
            full: v,
            revision: parseInt(parts[2])
          };
        }).sort((a, b) => b.revision - a.revision);
        
        const latestVersion = versions[0];
        const version: WAVersion = [2, 3000, latestVersion.revision];
        
        logger.info(`Versão obtida via scraping WPPConnect: ${version.join('.')} (revision: ${latestVersion.revision})`);
        
        return {
          version,
          isLatest: true,
          source: 'wppconnect'
        };
      }
      
      throw new Error('Não foi possível extrair a versão da página do WPPConnect');
      
    } catch (error) {
      logger.error('Erro ao buscar versão do WPPConnect:', error);
      
      return {
        version: [2, 3000, 1024480144], // Versão fallback
        isLatest: false,
        source: 'fallback',
        error
      };
    }
  }

  /**
   * Busca a versão usando o método nativo do Baileys
   */
  private async fetchFromBaileys(): Promise<VersionResult> {
    try {
      const { fetchLatestBaileysVersion } = await import('@itsukichan/baileys');
      const result = await fetchLatestBaileysVersion();
      
      return {
        version: result.version,
        isLatest: result.isLatest,
        source: 'baileys',
        error: result.error
      };
    } catch (error) {
      logger.error('Erro ao buscar versão via Baileys:', error);
      
      return {
        version: [2, 3000, 1024480144], // Versão fallback
        isLatest: false,
        source: 'fallback',
        error
      };
    }
  }

  /**
   * Obtém a versão mais recente do WhatsApp Web
   * Prioriza WPPConnect, com fallback para Baileys
   */
  public async getLatestVersion(forceRefresh: boolean = false): Promise<VersionResult> {
    // Verifica cache
    if (!forceRefresh && this.cachedVersion && Date.now() < this.cacheExpiry) {
      logger.debug('Retornando versão do cache');
      return this.cachedVersion;
    }

    try {
      // Tenta primeiro o WPPConnect
      const wppResult = await this.fetchFromWPPConnect();
      
      if (wppResult.isLatest && !wppResult.error) {
        this.cachedVersion = wppResult;
        this.cacheExpiry = Date.now() + this.CACHE_DURATION;
        return wppResult;
      }
      
      // Fallback para Baileys
      logger.warn('WPPConnect falhou, usando Baileys como fallback');
      const baileysResult = await this.fetchFromBaileys();
      
      this.cachedVersion = baileysResult;
      this.cacheExpiry = Date.now() + this.CACHE_DURATION;
      
      return baileysResult;
      
    } catch (error) {
      logger.error('Erro ao obter versão do WhatsApp Web:', error);
      
      // Retorna versão fallback
      const fallbackResult: VersionResult = {
        version: [2, 3000, 1024480144],
        isLatest: false,
        source: 'fallback',
        error
      };
      
      return fallbackResult;
    }
  }

  /**
   * Limpa o cache de versão
   */
  public clearCache(): void {
    this.cachedVersion = null;
    this.cacheExpiry = 0;
    logger.debug('Cache de versão limpo');
  }

  /**
   * Obtém informações sobre a versão em cache
   */
  public getCacheInfo(): { cached: boolean; expiresIn: number; version?: WAVersion } {
    const now = Date.now();
    const cached = this.cachedVersion !== null && now < this.cacheExpiry;
    
    return {
      cached,
      expiresIn: cached ? this.cacheExpiry - now : 0,
      version: this.cachedVersion?.version
    };
  }

  /**
   * Compara duas versões do WhatsApp
   */
  public compareVersions(version1: WAVersion, version2: WAVersion): number {
    for (let i = 0; i < 3; i++) {
      if (version1[i] > version2[i]) return 1;
      if (version1[i] < version2[i]) return -1;
    }
    return 0;
  }

  /**
   * Formata uma versão para string legível
   */
  public formatVersion(version: WAVersion): string {
    return version.join('.');
  }
}

// Instância singleton
export const whatsAppVersionService = WhatsAppVersionService.getInstance();

// Função utilitária para uso direto
export async function getLatestWhatsAppVersion(forceRefresh: boolean = false): Promise<VersionResult> {
  return whatsAppVersionService.getLatestVersion(forceRefresh);
}

export default WhatsAppVersionService;
export type { VersionResult, WPPConnectVersionResponse };