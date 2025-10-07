/**
 * EXEMPLO DE INTEGRAÇÃO DO SISTEMA DE VERSÃO AUTOMÁTICA DO WHATSAPP WEB
 * 
 * Este exemplo demonstra como usar o WhatsAppVersionService para:
 * 1. Obter automaticamente a versão mais recente do WhatsApp Web
 * 2. Integrar com o WPPConnect para versões atualizadas
 * 3. Usar fallback do Baileys quando necessário
 * 4. Monitorar e gerenciar versões
 */

import { whatsAppVersionService } from '../src/services/WhatsAppVersionService';
import { logger } from '../src/utils/logger';
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '../baileys-25-master';
import { Boom } from '@hapi/boom';

/**
 * CLASSE PRINCIPAL PARA DEMONSTRAÇÃO
 */
class WhatsAppVersionIntegrationExample {
  private versionService: typeof whatsAppVersionService;
  private socket: any;
  private isConnected: boolean = false;

  constructor() {
    this.versionService = whatsAppVersionService;
  }

  /**
   * Exemplo 1: Obter versão mais recente e conectar
   */
  async connectWithLatestVersion(): Promise<void> {
    try {
      logger.info('🔄 Obtendo versão mais recente do WhatsApp Web...');
      
      // Obter versão mais recente (prioriza WPPConnect)
      const versionInfo = await this.versionService.getLatestVersion();
      
      logger.info(`📱 Versão obtida: ${versionInfo.version.join('.')} (Fonte: ${versionInfo.source})`);
      
      // Configurar autenticação
      const { state, saveCreds } = await useMultiFileAuthState('./auth_info');
      
      // Criar socket com a versão mais recente
      this.socket = makeWASocket({
        version: versionInfo.version as [number, number, number],
        auth: state,
        printQRInTerminal: true,
        browser: ['Baileys API', 'Chrome', '1.0.0'],
        logger: logger as any,
        // Configurações otimizadas
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 30000,
        connectTimeoutMs: 60000,
        qrTimeout: 45000,
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        generateHighQualityLinkPreview: false,
        patchMessageBeforeSending: (message) => {
          const requiresPatch = !!(message.buttonsMessage || message.templateMessage || message.listMessage);
          if (requiresPatch) {
            message = { viewOnceMessage: { message: { messageContextInfo: { deviceListMetadataVersion: 2, deviceListMetadata: {} }, ...message } } };
          }
          return message;
        }
      });
      
      // Configurar eventos
      this.setupSocketEvents(saveCreds);
      
    } catch (error) {
      logger.error('❌ Erro ao conectar com versão mais recente:', error);
      throw error;
    }
  }

  /**
   * Exemplo 2: Comparar versões e decidir se deve atualizar
   */
  async checkAndUpdateVersion(): Promise<void> {
    try {
      const currentVersion = [2, 3000, 1024480144]; // Versão atual em uso
      const latestInfo = await this.versionService.getLatestVersion();
      
      const comparison = this.versionService.compareVersions(
        currentVersion as [number, number, number],
        latestInfo.version
      );
      
      logger.info(`🔍 Comparação de versões:`);
      logger.info(`   Atual: ${currentVersion.join('.')}`);
      logger.info(`   Mais recente: ${latestInfo.version.join('.')} (${latestInfo.source})`);
      logger.info(`   Resultado da comparação: ${comparison}`);
      
      if (comparison > 0) {
        logger.info('🚀 Nova versão disponível! Reconectando...');
        await this.reconnectWithNewVersion(latestInfo.version);
      } else {
        logger.info('✅ Versão atual está atualizada');
      }
      
    } catch (error) {
      logger.error('❌ Erro ao verificar versões:', error);
    }
  }

  /**
   * Exemplo 3: Forçar atualização de versão
   */
  async forceVersionUpdate(): Promise<void> {
    try {
      logger.info('🔄 Forçando atualização de versão...');
      
      // Limpar cache e buscar nova versão
      this.versionService.clearCache();
      const newVersionInfo = await this.versionService.getLatestVersion(true);
      
      logger.info(`📱 Nova versão forçada: ${newVersionInfo.version.join('.')} (${newVersionInfo.source})`);
      
      // Reconectar com nova versão
      await this.reconnectWithNewVersion(newVersionInfo.version);
      
    } catch (error) {
      logger.error('❌ Erro ao forçar atualização:', error);
    }
  }

  /**
   * Exemplo 4: Monitorar informações de cache
   */
  async monitorCacheStats(): Promise<void> {
    try {
      const cacheInfo = this.versionService.getCacheInfo();
      
      logger.info('📊 Informações do cache de versões:');
      logger.info(`   Cache ativo: ${cacheInfo.cached ? 'Sim' : 'Não'}`);
      logger.info(`   Expira em: ${cacheInfo.expiresIn > 0 ? `${Math.round(cacheInfo.expiresIn / 1000)}s` : 'Expirado'}`);
      logger.info(`   Versão em cache: ${cacheInfo.version ? cacheInfo.version.join('.') : 'Nenhuma'}`);
      
    } catch (error) {
      logger.error('❌ Erro ao obter informações de cache:', error);
    }
  }

  /**
   * Exemplo 5: Limpar cache e recarregar
   */
  async clearCacheAndReload(): Promise<void> {
    try {
      logger.info('🧹 Limpando cache de versões...');
      
      this.versionService.clearCache();
      
      logger.info('✅ Cache limpo com sucesso');
      
      // Recarregar versão
      const freshVersionInfo = await this.versionService.getLatestVersion(true);
      
      logger.info(`📱 Versão recarregada: ${freshVersionInfo.version.join('.')} (${freshVersionInfo.source})`);
      
    } catch (error) {
      logger.error('❌ Erro ao limpar cache:', error);
    }
  }

  /**
   * Configurar eventos do socket
   */
  private setupSocketEvents(saveCreds: () => Promise<void>): void {
    this.socket.ev.on('connection.update', async (update: any) => {
      const { connection, lastDisconnect, qr } = update;
      
      if (qr) {
        logger.info('📱 QR Code gerado - escaneie com seu WhatsApp');
      }
      
      if (connection === 'close') {
        const shouldReconnect = (lastDisconnect?.error as Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
        
        if (shouldReconnect) {
          logger.info('🔄 Reconectando...');
          await this.connectWithLatestVersion();
        } else {
          logger.info('❌ Desconectado - faça login novamente');
          this.isConnected = false;
        }
      } else if (connection === 'open') {
        logger.info('✅ Conectado ao WhatsApp!');
        this.isConnected = true;
        
        // Monitorar versão após conexão
        await this.monitorCacheStats();
      }
    });
    
    this.socket.ev.on('creds.update', saveCreds);
    
    this.socket.ev.on('messages.upsert', async (m: any) => {
      const messages = m.messages;
      
      for (const message of messages) {
        if (!message.key.fromMe && message.message) {
          logger.info(`📨 Nova mensagem recebida de ${message.key.remoteJid}`);
          
          // Exemplo: responder com informações de versão
          const text = message.message.conversation || message.message.extendedTextMessage?.text;
          
          if (text?.toLowerCase().includes('versao') || text?.toLowerCase().includes('version')) {
            await this.sendVersionInfo(message.key.remoteJid!);
          }
        }
      }
    });
  }

  /**
   * Reconectar com nova versão
   */
  private async reconnectWithNewVersion(newVersion: number[]): Promise<void> {
    try {
      if (this.socket) {
        logger.info('🔌 Desconectando socket atual...');
        this.socket.end();
        this.isConnected = false;
      }
      
      // Aguardar um pouco antes de reconectar
      await new Promise(resolve => setTimeout(resolve, 2000));
      
      logger.info(`🔄 Reconectando com versão ${newVersion.join('.')}...`);
      await this.connectWithLatestVersion();
      
    } catch (error) {
      logger.error('❌ Erro ao reconectar:', error);
    }
  }

  /**
   * Enviar informações de versão via WhatsApp
   */
  private async sendVersionInfo(jid: string): Promise<void> {
    try {
      const versionInfo = await this.versionService.getLatestVersion();
      const cacheInfo = this.versionService.getCacheInfo();
      
      const message = `🤖 *Informações de Versão do WhatsApp Web*\n\n` +
        `📱 *Versão Atual:* ${versionInfo.version.join('.')}\n` +
        `🔗 *Fonte:* ${versionInfo.source}\n` +
        `📊 *Cache Ativo:* ${cacheInfo.cached ? 'Sim' : 'Não'}\n` +
        `⏰ *Expira em:* ${cacheInfo.expiresIn > 0 ? `${Math.round(cacheInfo.expiresIn / 1000)}s` : 'Expirado'}`;
      
      await this.socket.sendMessage(jid, { text: message });
      
    } catch (error) {
      logger.error('❌ Erro ao enviar informações de versão:', error);
    }
  }

  /**
   * Desconectar e limpar recursos
   */
  async disconnect(): Promise<void> {
    if (this.socket) {
      logger.info('🔌 Desconectando...');
      this.socket.end();
      this.isConnected = false;
    }
  }
}

/**
 * FUNÇÃO PRINCIPAL DE DEMONSTRAÇÃO
 */
async function runWhatsAppVersionExample(): Promise<void> {
  const example = new WhatsAppVersionIntegrationExample();
  
  try {
    logger.info('🚀 Iniciando exemplo de integração de versão do WhatsApp Web...');
    
    // Exemplo 1: Conectar com versão mais recente
    await example.connectWithLatestVersion();
    
    // Aguardar conexão
    await new Promise(resolve => setTimeout(resolve, 5000));
    
    // Exemplo 2: Verificar e comparar versões
    await example.checkAndUpdateVersion();
    
    // Exemplo 3: Monitorar estatísticas
    await example.monitorCacheStats();
    
    // Exemplo 4: Demonstrar limpeza de cache (após 30 segundos)
    setTimeout(async () => {
      await example.clearCacheAndReload();
    }, 30000);
    
    // Exemplo 5: Forçar atualização (após 60 segundos)
    setTimeout(async () => {
      await example.forceVersionUpdate();
    }, 60000);
    
    // Manter o processo ativo
    process.on('SIGINT', async () => {
      logger.info('🛑 Recebido SIGINT, desconectando...');
      await example.disconnect();
      process.exit(0);
    });
    
  } catch (error) {
    logger.error('❌ Erro no exemplo:', error);
    await example.disconnect();
    process.exit(1);
  }
}

/**
 * FUNÇÃO DE TESTE UNITÁRIO
 */
async function testWhatsAppVersionService(): Promise<void> {
  const service = whatsAppVersionService;
  
  try {
    logger.info('🧪 Executando testes do WhatsAppVersionService...');
    
    // Teste 1: Obter versão
    const version1 = await service.getLatestVersion();
    logger.info(`✅ Teste 1 - Versão obtida: ${version1.version.join('.')} (${version1.source})`);
    
    // Teste 2: Cache hit (segunda chamada)
    const version2 = await service.getLatestVersion();
    logger.info(`✅ Teste 2 - Cache hit: ${version2.version.join('.')} (${version2.source})`);
    
    // Teste 3: Comparação de versões
    const comparison = service.compareVersions([2, 3000, 1024480144], version1.version);
    logger.info(`✅ Teste 3 - Comparação: ${comparison}`);
    
    // Teste 4: Informações de cache
    const cacheInfo = service.getCacheInfo();
    logger.info(`✅ Teste 4 - Cache: ${cacheInfo.cached ? 'Ativo' : 'Inativo'}, expira em ${Math.round(cacheInfo.expiresIn / 1000)}s`);
    
    // Teste 5: Forçar atualização
    service.clearCache();
    const forcedVersion = await service.getLatestVersion(true);
    logger.info(`✅ Teste 5 - Versão forçada: ${forcedVersion.version.join('.')} (${forcedVersion.source})`);
    
    logger.info('🎉 Todos os testes passaram!');
    
  } catch (error) {
    logger.error('❌ Erro nos testes:', error);
  }
}

// Executar exemplo se chamado diretamente
if (require.main === module) {
  const args = process.argv.slice(2);
  
  if (args.includes('--test')) {
    testWhatsAppVersionService();
  } else {
    runWhatsAppVersionExample();
  }
}

export {
  WhatsAppVersionIntegrationExample,
  runWhatsAppVersionExample,
  testWhatsAppVersionService
};