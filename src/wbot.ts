import * as Sentry from "@sentry/node";
import makeWASocket, {
  WASocket,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  makeInMemoryStore,
  isJidBroadcast,
  ConnectionState
} from "@itsukichan/baileys";
import { getAggregateVotesInPollMessage } from "@itsukichan/baileys";
import P from "pino";
import axios from "axios";
import { HttpsProxyAgent } from "https-proxy-agent";

import Whatsapp from "./models/Whatsapp";
import { 
  baileysConfigManager, 
  reconnectionManager, 
  createOptimizedBaileysConfig,
  handleBaileysError,
  resetBaileysFailures
} from "./config/optimizedBaileysConfig";
import { reconnectionService } from "./services/reconnectionService";
import { logger } from "./utils/logger";
import MAIN_LOGGER from "@itsukichan/baileys/lib/Utils/logger";
import authState, { cleanupSessionBackups } from "./helpers/authState";
import { Boom } from "@hapi/boom";
import AppError from "./errors/AppError";
import ContactMappingService from "./services/ContactMappingService";
import WebhookEnrichmentMiddleware from "./middleware/webhookEnrichment";
import { baileysCache, instanceCache, webhookCache } from "./cache";
import { whatsAppVersionService, getLatestWhatsAppVersion } from "./services/WhatsAppVersionService";

const loggerBaileys = MAIN_LOGGER.child({});
loggerBaileys.level = "error";

// **STORE GLOBAL PARA MENSAGENS** - Necessário para getMessage e tratamento de polls
export const messageStore = new Map<string, any>();

// **FUNÇÕES UTILITÁRIAS DO SISTEMA DE CACHE MELHORADO**
export const cacheUtils = {
  // Cache de instâncias
  async setInstanceData(instanceId: number, key: string, data: any, ttl?: number) {
    if (instanceCache.isEnabled()) {
      await instanceCache.set(`instance_${instanceId}_${key}`, data, ttl);
    }
  },

  async getInstanceData(instanceId: number, key: string) {
    if (instanceCache.isEnabled()) {
      return await instanceCache.get(`instance_${instanceId}_${key}`);
    }
    return null;
  },

  async deleteInstanceData(instanceId: number, key?: string) {
    if (instanceCache.isEnabled()) {
      if (key) {
        await instanceCache.delete(`instance_${instanceId}_${key}`);
      } else {
        await instanceCache.deleteAll(`instance_${instanceId}`);
      }
    }
  },

  // Cache do Baileys (mensagens, contatos, etc.)
  async setBaileysData(instanceId: number, type: string, key: string, data: any, ttl?: number) {
    if (baileysCache.isEnabled()) {
      await baileysCache.hSet(`baileys_${instanceId}_${type}`, key, data);
    }
  },

  async getBaileysData(instanceId: number, type: string, key: string) {
    if (baileysCache.isEnabled()) {
      return await baileysCache.hGet(`baileys_${instanceId}_${type}`, key);
    }
    return null;
  },

  async deleteBaileysData(instanceId: number, type?: string, key?: string) {
    if (baileysCache.isEnabled()) {
      if (type && key) {
        await baileysCache.hDelete(`baileys_${instanceId}_${type}`, key);
      } else if (type) {
        await baileysCache.delete(`baileys_${instanceId}_${type}`);
      } else {
        await baileysCache.deleteAll(`baileys_${instanceId}`);
      }
    }
  },

  // Cache de webhooks
  async setWebhookCache(key: string, data: any, ttl?: number) {
    if (webhookCache.isEnabled()) {
      await webhookCache.set(key, data, ttl);
    }
  },

  async getWebhookCache(key: string) {
    if (webhookCache.isEnabled()) {
      return await webhookCache.get(key);
    }
    return null;
  }
};

// **FUNÇÃO MELHORADA PARA OBTER MENSAGEM DO STORE**
const getMessageFromStore = async (key: any) => {
  try {
    if (!key || !key.id) {
      return undefined;
    }

    const messageKey = `${key.remoteJid || ''}-${key.id}`;
    const storedMessage = messageStore.get(messageKey);
    
    if (storedMessage) {
      logger.debug(`📨 Mensagem encontrada no store: ${messageKey}`);
      return storedMessage;
    }

    // Se não encontrar no store em memória, verifica no cache do Baileys
    if (key.remoteJid && baileysCache.isEnabled()) {
      const instanceId = extractInstanceId(key.remoteJid);
      if (instanceId) {
        const cachedMessage = await cacheUtils.getBaileysData(instanceId, 'messages', key.id);
        if (cachedMessage) {
          logger.debug(`📨 Mensagem encontrada no cache: ${messageKey}`);
          // Adiciona de volta ao store em memória para acesso rápido
          messageStore.set(messageKey, cachedMessage);
          return cachedMessage;
        }
      }
    }

    logger.debug(`❌ Mensagem não encontrada no store: ${messageKey}`);
    return undefined;
  } catch (error) {
    logger.debug(`❌ Erro ao buscar mensagem no store:`, error);
    return undefined;
  }
};

// Função auxiliar para extrair instanceId do remoteJid
const extractInstanceId = (remoteJid: string): number | null => {
  try {
    // Implementação básica - pode ser ajustada conforme a estrutura do projeto
    const match = remoteJid.match(/(\d+)/);
    return match ? parseInt(match[1]) : null;
  } catch (error) {
    logger.error('Erro ao extrair instanceId:', error);
    return null;
  }
};

// **FUNÇÃO OTIMIZADA PARA ARMAZENAR MENSAGEM NO STORE**
const storeMessage = async (message: any) => {
  try {
    if (message && message.key && message.key.id) {
      const messageKey = `${message.key.remoteJid || ''}-${message.key.id}`;
      messageStore.set(messageKey, message);
      
      // Armazena também no cache do Baileys se habilitado
      if (message.key.remoteJid && baileysCache.isEnabled()) {
        const instanceId = extractInstanceId(message.key.remoteJid);
        if (instanceId) {
          await cacheUtils.setBaileysData(instanceId, 'messages', message.key.id, message, 3600); // TTL de 1 hora
        }
      }
      
      // Log especial para mensagens de poll
      const isPollCreation = message.message?.pollCreationMessage || 
                           message.message?.pollCreationMessageV2 || 
                           message.message?.pollCreationMessageV3;
      
      if (isPollCreation) {
        logger.info(`📊 Poll armazenado no store:`, {
          messageKey: messageKey,
          pollName: isPollCreation.name,
          optionsCount: isPollCreation.options?.length || 0
        });
      }
      
      // Limpeza inteligente do store
      if (messageStore.size > 2000) {
        const keysToCheck = Array.from(messageStore.keys());
        let deletedCount = 0;
        
        for (const key of keysToCheck) {
          if (deletedCount >= 500) break;
          
          const storedMsg = messageStore.get(key);
          const isStoredPoll = storedMsg?.message?.pollCreationMessage || 
                              storedMsg?.message?.pollCreationMessageV2 || 
                              storedMsg?.message?.pollCreationMessageV3;
          
          if (!isStoredPoll) {
            messageStore.delete(key);
            deletedCount++;
          }
        }
        
        logger.debug(`🧹 Store limpo: removidas ${deletedCount} mensagens, mantendo ${messageStore.size} mensagens`);
      }
    }
  } catch (error) {
    logger.debug(`❌ Erro ao armazenar mensagem:`, error);
  }
};

// **FUNÇÃO MELHORADA PARA DESCRIPTOGRAFAR VOTOS DE POLL**
export const decryptPollVoteMessage = async (
  pollCreation: any,
  pollUpdates: any
): Promise<any> => {
  try {
    logger.info(`🗳️ Descriptografando voto de poll:`, {
      pollCreation: !!pollCreation,
      pollUpdates: !!pollUpdates,
      pollCreationHasMessage: !!pollCreation?.message,
      pollCreationPollMessage: !!(pollCreation?.message?.pollCreationMessage || 
                                  pollCreation?.message?.pollCreationMessageV2 || 
                                  pollCreation?.message?.pollCreationMessageV3)
    });

    if (!pollCreation || !pollUpdates || !Array.isArray(pollUpdates) || pollUpdates.length === 0) {
      logger.warn(`❌ Dados insuficientes para descriptografar voto de poll`);
      return [];
    }

    const pollMessage = pollCreation.message?.pollCreationMessage || 
                       pollCreation.message?.pollCreationMessageV2 || 
                       pollCreation.message?.pollCreationMessageV3;

    if (!pollMessage) {
      logger.warn(`❌ Mensagem de criação de poll não encontrada na estrutura`);
      return [];
    }

    logger.info(`📊 Dados do poll encontrados:`, {
      pollName: pollMessage.name,
      optionsCount: pollMessage.options?.length || 0,
      updateCount: pollUpdates.length
    });

    const pollResults = getAggregateVotesInPollMessage({
      message: pollCreation,
      pollUpdates: pollUpdates
    });
    
    logger.info(`✅ Voto descriptografado com sucesso:`, {
      votesDecrypted: pollResults?.length || 0,
      pollResults: pollResults
    });

    return pollResults || [];
  } catch (error) {
    logger.error(`❌ Erro ao descriptografar voto de poll:`, error);
    return [];
  }
};

// **TIPOS E INTERFACES**
type Session = WASocket & {
  id?: number;
  connectionState?: string;
  lastActivity?: Date;
  isInitializing?: boolean;
};

interface WebhookConfig {
  url: string;
  events: string[];
}

// **CONFIGURAÇÕES**
const CONNECTION_CONFIG = {
  WEBHOOK_TIMEOUT: 30000, // 30 segundos - timeout aumentado para melhor performance
  WEBHOOK_MAX_RETRIES: 3,
  QR_MAX_RETRIES: 5,
  RECONNECT_INTERVAL: 5000, // 5 segundos
  // Configurações de timeout melhoradas
  CONNECT_TIMEOUT: 60000, // 60 segundos para conexão inicial
  DEFAULT_QUERY_TIMEOUT: 60000, // 60 segundos para queries
  AUTH_TIMEOUT: 60000, // 60 segundos para autenticação
  // Configurações de reconexão robusta
  MAX_RECONNECT_ATTEMPTS: 5,
  RECONNECT_BASE_DELAY: 2000, // 2 segundos base
  RECONNECT_MAX_DELAY: 30000, // 30 segundos máximo
  // Configurações de inicialização sequencial
  SEQUENTIAL_INIT_DELAY: 3000, // 3 segundos entre inicializações
  BATCH_SIZE: 3, // Máximo 3 sessões simultâneas para sessões com dados
  BATCH_DELAY: 2000 // 2 segundos entre lotes
};

// Configurações otimizadas do Baileys baseadas na análise
const getOptimizedBaileysConfig = () => {
  return createOptimizedBaileysConfig({
    enabled: proxyConfig.enabled,
    host: proxyConfig.host,
    port: proxyConfig.port,
    auth: proxyConfig.username && proxyConfig.password 
      ? `${proxyConfig.username}:${proxyConfig.password}` 
      : undefined
  });
};

// **ARMAZENAMENTO EM MEMÓRIA**
const sessions: Session[] = [];
const webhookMap = new Map<number, string>(); // instanceId -> webhook URL
const retriesQrCodeMap = new Map<number, number>();
const webhookRetryCounter = new Map<string, number>();
// Controle de reconexão robusta
const reconnectAttempts = new Map<number, number>();
const reconnectTimers = new Map<number, NodeJS.Timeout>();
// Configuração de proxy (opcional)
const proxyConfig = {
  enabled: process.env.PROXY_ENABLED === 'true',
  host: process.env.PROXY_HOST,
  port: process.env.PROXY_PORT ? parseInt(process.env.PROXY_PORT) : undefined,
  username: process.env.PROXY_USERNAME,
  password: process.env.PROXY_PASSWORD
};
// Fila de inicialização sequencial
const initializationQueue: Array<{ whatsapp: Whatsapp; resolve: (value: Session) => void; reject: (reason?: any) => void }> = [];
let isProcessingQueue = false;

// **FUNÇÕES AUXILIARES PARA RECONEXÃO E PROXY**

// Calcular delay de reconexão com backoff exponencial
const calculateReconnectDelay = (attempt: number): number => {
  const delay = CONNECTION_CONFIG.RECONNECT_BASE_DELAY * Math.pow(2, attempt - 1);
  return Math.min(delay, CONNECTION_CONFIG.RECONNECT_MAX_DELAY);
};

// Configurar proxy se habilitado
const createProxyAgent = () => {
  if (!proxyConfig.enabled || !proxyConfig.host || !proxyConfig.port) {
    return undefined;
  }
  
  const proxyUrl = proxyConfig.username && proxyConfig.password
    ? `http://${proxyConfig.username}:${proxyConfig.password}@${proxyConfig.host}:${proxyConfig.port}`
    : `http://${proxyConfig.host}:${proxyConfig.port}`;
    
  logger.info(`🌐 Configurando proxy: ${proxyConfig.host}:${proxyConfig.port}`);
  return new HttpsProxyAgent(proxyUrl);
};

// Limpar timers de reconexão
const clearReconnectTimer = (whatsappId: number): void => {
  const timer = reconnectTimers.get(whatsappId);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(whatsappId);
  }
};

// **INICIALIZAÇÃO SEQUENCIAL COM FILA**
const processInitializationQueue = async (): Promise<void> => {
  if (isProcessingQueue || initializationQueue.length === 0) {
    return;
  }
  
  isProcessingQueue = true;
  logger.info(`🚀 Processando fila de inicialização: ${initializationQueue.length} sessões pendentes`);
  
  while (initializationQueue.length > 0) {
    const { whatsapp, resolve, reject } = initializationQueue.shift()!;
    
    try {
      logger.info(`⚡ Iniciando sessão sequencial: ${whatsapp.name} (ID: ${whatsapp.id})`);
      const session = await initWASocketDirect(whatsapp);
      resolve(session);
      logger.info(`✅ Sessão sequencial conectada: ${whatsapp.name} (ID: ${whatsapp.id})`);
    } catch (error) {
      logger.error(`❌ Erro na inicialização sequencial ${whatsapp.name}: ${error.message}`);
      reject(error);
    }
    
    // Delay entre inicializações para evitar sobrecarga
    if (initializationQueue.length > 0) {
      logger.info(`⏳ Aguardando ${CONNECTION_CONFIG.SEQUENTIAL_INIT_DELAY}ms antes da próxima inicialização...`);
      await new Promise(resolve => setTimeout(resolve, CONNECTION_CONFIG.SEQUENTIAL_INIT_DELAY));
    }
  }
  
  isProcessingQueue = false;
  logger.info(`✅ Fila de inicialização processada completamente`);
};

// Função wrapper para inicialização sequencial
const initWASocketSequential = async (whatsapp: Whatsapp): Promise<Session> => {
  return new Promise((resolve, reject) => {
    initializationQueue.push({ whatsapp, resolve, reject });
    processInitializationQueue();
  });
};

// Função de inicialização direta (sem fila)
const initWASocketDirect = async (whatsapp: Whatsapp): Promise<Session> => {
  // Esta é a implementação original do initWASocket
  // Vamos manter a lógica atual mas renomear para evitar conflito
  return initWASocket(whatsapp);
};

// **FUNÇÃO PARA CONFIGURAR WEBHOOK**
export const setInstanceWebhook = async (instanceId: number, url: string): Promise<void> => {
  try {
    // Validar URL
    new URL(url);
    
    // Buscar instância no banco
    const whatsapp = await Whatsapp.findByPk(instanceId);
    if (!whatsapp) {
      throw new Error(`Instância ${instanceId} não encontrada`);
    }

    // Salvar no banco
    await whatsapp.update({ webhookConfig: url });
    
    // Atualizar cache em memória
    webhookMap.set(instanceId, url);
    
    logger.info(`✅ Webhook configurado para instância ${instanceId}: ${url}`);
  } catch (error) {
    logger.error(`❌ Erro ao configurar webhook para instância ${instanceId}: ${error.message}`);
    throw error;
  }
};

// **FUNÇÃO PARA OBTER WEBHOOK**
export const getInstanceWebhook = async (instanceId: number): Promise<string | undefined> => {
  try {
    // Verificar cache primeiro
    if (webhookMap.has(instanceId)) {
      return webhookMap.get(instanceId);
    }

    // Buscar no banco
    const whatsapp = await Whatsapp.findByPk(instanceId);
    if (!whatsapp || !whatsapp.webhookConfig) {
      return undefined;
    }

    // Atualizar cache
    webhookMap.set(instanceId, whatsapp.webhookConfig);
    return whatsapp.webhookConfig;
    } catch (error) {
    logger.error(`❌ Erro ao obter webhook para instância ${instanceId}: ${error.message}`);
    return undefined;
  }
};

// **FUNÇÃO PARA DISPARAR WEBHOOK**
export const triggerWebhook = async (
  instanceId: number,
  event: string,
  data: any
): Promise<void> => {
  try {
    const webhookUrl = await getInstanceWebhook(instanceId);
    
    if (!webhookUrl) {
      logger.debug(`Webhook não configurado para instância ${instanceId}`);
      return;
    }

    // Enriquecer dados com informações de mapeamento JID/LID
    let enrichedData = data;
    if (WebhookEnrichmentMiddleware.shouldEnrichEvent(event)) {
      try {
        enrichedData = await WebhookEnrichmentMiddleware.enrichWebhookPayload(
          instanceId,
          event,
          data
        );
        logger.debug(`📈 [${instanceId}] Webhook ${event} enriquecido com mapeamento JID/LID`);
      } catch (enrichError) {
        logger.error(`❌ [${instanceId}] Erro ao enriquecer webhook ${event}: ${enrichError.message}`);
        // Continuar com dados originais em caso de erro
        enrichedData = data;
      }
    }

    const payload = {
      event,
      instance: { id: instanceId },
      data: enrichedData,
      timestamp: Date.now()
    };

    logger.info(`📡 Enviando webhook ${event} para instância ${instanceId}: ${webhookUrl}`);
    
    await sendWebhookRequest(webhookUrl, payload, event);
  } catch (error) {
    logger.error(`❌ Erro ao processar webhook ${event} para instância ${instanceId}: ${error.message}`);
  }
};

// **FUNÇÃO AUXILIAR PARA ENVIAR WEBHOOK**
async function sendWebhookRequest(url: string, payload: any, eventType: string): Promise<void> {
  try {
    const response = await axios.post(url, payload, {
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "BaileysAPI/1.0",
        "X-Webhook-Event": eventType
      },
      timeout: CONNECTION_CONFIG.WEBHOOK_TIMEOUT
    });

    if (response.status >= 200 && response.status < 300) {
      logger.info(`✅ Webhook entregue: ${eventType} para ${url}, status: ${response.status}`);
    } else {
      throw new Error(`Status HTTP inesperado: ${response.status}`);
    }
  } catch (error) {
    logger.error(`❌ Erro ao enviar webhook ${eventType}: ${error.message}`);
    throw error;
  }
}

// **FUNÇÃO PARA ATUALIZAR STATUS NO BANCO E WEBHOOK**
const updateWhatsappStatus = async (
  whatsapp: Whatsapp, 
  status: string, 
  qrcode: string | null = null,
  skipWebhooks: boolean = false,  // Nova opção para pular webhooks
  clearSession: boolean = false   // Nova opção para limpar sessão
): Promise<void> => {
  try {
    const updateData: any = { status, updatedAt: new Date() };
    
    if (qrcode !== null) {
      updateData.qrcode = qrcode;
    }

    // Limpar QR code quando conectado
    if (status === "CONNECTED") {
      updateData.qrcode = "";
    }

    // **LIMPAR SESSÃO QUANDO SOLICITADO** (ex: logout)
    if (clearSession) {
      updateData.session = null;
      logger.info(`🧹 [${whatsapp.id}] Limpando sessão no banco (clearSession=true)`);
    }

    await whatsapp.update(updateData);
    await whatsapp.reload();

    logger.info(`📊 [${whatsapp.id}] Status atualizado: ${status}${qrcode ? `, QR: ${qrcode.length} chars` : ''}${clearSession ? ', Session: LIMPA' : ''}`);

    // **DISPARAR WEBHOOKS** - Só se não foi solicitado para pular
    if (!skipWebhooks) {
      if (status) {
        await triggerWebhook(whatsapp.id, "status.update", {
          id: whatsapp.id,
          name: whatsapp.name,
          status: status,
          qrcode: qrcode || "",
          updatedAt: whatsapp.updatedAt
        });
      }

      if (qrcode && qrcode.length > 0) {
        await triggerWebhook(whatsapp.id, "qr.update", {
          id: whatsapp.id,
          name: whatsapp.name,
          qrcode: qrcode,
          status: status,
          updatedAt: whatsapp.updatedAt
        });
      }
    } else {
      logger.info(`📊 [${whatsapp.id}] Webhooks pulados (já enviados imediatamente)`);
    }

  } catch (error) {
    logger.error(`❌ [${whatsapp.id}] Erro ao atualizar status: ${error.message}`);
    throw error;
  }
};

// **OBTER SESSÃO**
export const getWbot = (whatsappId: number): Session => {
  const sessionIndex = sessions.findIndex(s => s.id === whatsappId);

  if (sessionIndex === -1) {
    const availableSessions = sessions.map(s => `ID:${s.id}(${s.connectionState})`).join(', ');
    logger.error(`❌ Sessão ${whatsappId} não encontrada na memória.`);
    logger.error(`📋 Sessões disponíveis: [${availableSessions}]`);
    logger.error(`📊 Total de sessões em memória: ${sessions.length}`);
    throw new AppError("ERR_WAPP_NOT_INITIALIZED");
  }
  
  const session = sessions[sessionIndex];
  logger.debug(`✅ Sessão ${whatsappId} encontrada. Estado: ${session.connectionState}`);
  return session;
};
  
// **REMOVER SESSÃO COM LIMPEZA COMPLETA DE RECURSOS**
export const removeWbot = async (
  whatsappId: number,
  isLogout = true
): Promise<void> => {
  try {
    const sessionIndex = sessions.findIndex(s => s.id === whatsappId);
    if (sessionIndex !== -1) {
      const session = sessions[sessionIndex];
      
      logger.info(`🗑️ Removendo sessão ${whatsappId} (logout: ${isLogout})`);
      
      // **LIMPEZA COMPLETA DE EVENT LISTENERS**
      try {
        session.ev.removeAllListeners("connection.update");
        session.ev.removeAllListeners("creds.update");
        session.ev.removeAllListeners("messages.upsert");
        session.ev.removeAllListeners("messages.update");
        session.ev.removeAllListeners("presence.update");
        session.ev.removeAllListeners("groups.update");
        session.ev.removeAllListeners("groups.upsert");
        session.ev.removeAllListeners("group-participants.update");
        session.ev.removeAllListeners("call");
        session.ev.removeAllListeners("chats.update");
        session.ev.removeAllListeners("contacts.update");
        session.ev.removeAllListeners("contacts.upsert");
        session.ev.removeAllListeners("blocklist.update");
        logger.info(`🔇 [${whatsappId}] Todos os event listeners removidos`);
      } catch (err) {
        logger.error(`Erro ao remover listeners da sessão ${whatsappId}:`, err);
      }
      
      if (isLogout && session) {
        // **LOGOUT COMPLETO PARA DESCONEXÕES POR LOGOUT**
        try {
          await session.logout();
          logger.info(`✅ Logout realizado para sessão ${whatsappId}`);
        } catch (err) {
          logger.error(`Erro ao fazer logout da sessão ${whatsappId}:`, err);
        }
      }
      
      // **FECHAR WEBSOCKET**
      try {
        if (session.ws) {
          session.ws.close();
          logger.info(`🔌 WebSocket fechado para sessão ${whatsappId}`);
        }
      } catch (err) {
        logger.error(`Erro ao fechar WS da sessão ${whatsappId}:`, err);
      }

      // **LIMPAR DA MEMÓRIA**
      sessions.splice(sessionIndex, 1);
      retriesQrCodeMap.delete(whatsappId);
      webhookMap.delete(whatsappId);
      
      // **LIMPAR CONTADORES E TIMERS DE RECONEXÃO**
      clearReconnectTimer(whatsappId);
      reconnectAttempts.delete(whatsappId);
      logger.info(`🧹 [${whatsappId}] Contadores e timers de reconexão limpos`);
      
      // **LIMPAR CACHE DE MENSAGENS RELACIONADAS À SESSÃO**
      const messagesToDelete = [];
      for (const [key, value] of messageStore.entries()) {
        if (key.includes(`${whatsappId}-`) || key.includes(`-${whatsappId}`)) {
          messagesToDelete.push(key);
        }
      }
      messagesToDelete.forEach(key => messageStore.delete(key));
      
      // **LIMPAR CACHE PERSISTENTE DA INSTÂNCIA**
      try {
        if (instanceCache.isEnabled()) {
          await cacheUtils.deleteInstanceData(whatsappId);
          logger.info(`🧹 [${whatsappId}] Cache de instância limpo`);
        }
        
        if (baileysCache.isEnabled()) {
          await cacheUtils.deleteBaileysData(whatsappId);
          logger.info(`🧹 [${whatsappId}] Cache do Baileys limpo`);
        }
      } catch (error) {
        logger.error(`❌ [${whatsappId}] Erro ao limpar cache persistente:`, error);
      }
      
      // **LIMPAR BACKUPS DE SESSÃO (Evolution API)**
      try {
        const whatsappInstance = await Whatsapp.findByPk(whatsappId);
        if (whatsappInstance) {
          await cleanupSessionBackups(whatsappInstance);
          logger.info(`🧹 [${whatsappId}] Backups de sessão limpos`);
        }
      } catch (backupError) {
        logger.warn(`⚠️ [${whatsappId}] Erro ao limpar backups de sessão:`, backupError);
      }
      
      if (messagesToDelete.length > 0) {
        logger.info(`🧹 [${whatsappId}] Removidas ${messagesToDelete.length} mensagens do cache`);
      }
      
      logger.info(`✅ Sessão ${whatsappId} removida da memória. Sessões restantes: ${sessions.length}`);
    } else {
      logger.info(`ℹ️ Sessão ${whatsappId} não encontrada na memória`);
    }
  } catch (err) {
    logger.error(`❌ Erro ao remover sessão ${whatsappId}:`, err);
  }
};

// **INICIALIZAR SOCKET WHATSAPP**
export const initWASocket = async (whatsapp: Whatsapp): Promise<Session> => {
  return new Promise(async (resolve, reject) => {
    try {
      logger.info(`🚀 Iniciando sessão para ${whatsapp.name} (ID: ${whatsapp.id})`);

      const whatsappUpdate = await Whatsapp.findOne({
        where: { id: whatsapp.id }
      });

      if (!whatsappUpdate) {
        throw new Error(`WhatsApp ${whatsapp.id} não encontrado`);
      }

      const { id, name } = whatsappUpdate;
      
      // **OBTER VERSÃO MAIS RECENTE DO WHATSAPP WEB (WPPConnect + Baileys)**
      const versionResult = await getLatestWhatsAppVersion();
      const { version, isLatest, source } = versionResult;
      
      // **LOGGER PARA MOSTRAR VERSÃO NA INICIALIZAÇÃO**
      logger.info(`🚀 [${name}] INICIALIZANDO COM WHATSAPP WEB v${version.join(".")}`);
      logger.info(`📱 [${name}] Fonte da versão: ${source.toUpperCase()} | Mais recente: ${isLatest ? 'SIM' : 'NÃO'}`);
      
      if (versionResult.error) {
        logger.warn(`⚠️ [${name}] Aviso na obtenção da versão:`, versionResult.error.message || versionResult.error);
      }

      let retriesQrCode = retriesQrCodeMap.get(id) || 0;
      let wsocket: Session = null;

      // **STORE EM MEMÓRIA**
          const store = makeInMemoryStore({
        logger: loggerBaileys
          });

      // **ESTADO DE AUTENTICAÇÃO MELHORADO (Evolution API)**
      let authStateResult;
      try {
        authStateResult = await authState(whatsapp);
        logger.info(`🔐 [${name}] Estado de autenticação carregado com sucesso`);
      } catch (authError) {
        logger.error(`❌ [${name}] Erro ao carregar estado de autenticação:`, authError);
        
        // Tentar limpar sessão corrompida e recriar
        try {
          await whatsapp.update({ session: null });
          logger.warn(`🔄 [${name}] Sessão corrompida limpa, tentando recriar...`);
          authStateResult = await authState(whatsapp);
        } catch (recreateError) {
          logger.error(`❌ [${name}] Erro ao recriar estado de autenticação:`, recreateError);
          throw new Error(`Falha crítica no estado de autenticação para ${name}`);
        }
      }
      
      const { state, saveState } = authStateResult;
      
      // **VALIDAÇÃO ADICIONAL DO ESTADO (Evolution API)**
      if (!state.creds || !state.creds.noiseKey) {
        logger.error(`❌ [${name}] Estado de autenticação inválido após carregamento`);
        throw new Error(`Estado de autenticação inválido para ${name}`);
      }

      // **CONFIGURAR PROXY SE HABILITADO**
      const proxyAgent = createProxyAgent();
      
      // **OBTER CONFIGURAÇÕES OTIMIZADAS**
      const optimizedConfig = getOptimizedBaileysConfig();
      
      logger.info(`🔧 [${name}] Usando configurações otimizadas - Modo: ${optimizedConfig.mode}`);
      
      // **CACHES PARA OTIMIZAÇÃO (baseado na Evolution API)**
      const msgRetryCounterCache = {
        get: (key: string) => {
          // Retorna valor do store em memória (síncrono)
          const memoryValue = messageStore.get(`retry_${key}`);
          
          // Se não encontrar, tenta carregar do cache em background (assíncrono)
          if (memoryValue === undefined && baileysCache.isEnabled()) {
            cacheUtils.getBaileysData(id, 'retry', key).then(cachedValue => {
              if (cachedValue !== null) {
                messageStore.set(`retry_${key}`, cachedValue);
              }
            }).catch(err => logger.error('Erro ao carregar retry cache:', err));
          }
          
          return memoryValue;
        },
        set: (key: string, value: any) => {
          messageStore.set(`retry_${key}`, value);
          // Salva no cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.setBaileysData(id, 'retry', key, value, 1800)
              .catch(err => logger.error('Erro ao salvar retry cache:', err));
          }
        },
        del: (key: string) => {
          messageStore.delete(`retry_${key}`);
          // Remove do cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.deleteBaileysData(id, 'retry', key)
              .catch(err => logger.error('Erro ao deletar retry cache:', err));
          }
        },
        flushAll: () => {
          for (const [key] of messageStore) {
            if (key.startsWith('retry_')) messageStore.delete(key);
          }
          // Limpa cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.deleteBaileysData(id, 'retry')
              .catch(err => logger.error('Erro ao limpar retry cache:', err));
          }
        }
      };
      
      const userDevicesCache = {
        get: (key: string) => {
          // Retorna valor do store em memória (síncrono)
          const memoryValue = messageStore.get(`devices_${key}`);
          
          // Se não encontrar, tenta carregar do cache em background (assíncrono)
          if (memoryValue === undefined && baileysCache.isEnabled()) {
            cacheUtils.getBaileysData(id, 'devices', key).then(cachedValue => {
              if (cachedValue !== null) {
                messageStore.set(`devices_${key}`, cachedValue);
              }
            }).catch(err => logger.error('Erro ao carregar devices cache:', err));
          }
          
          return memoryValue;
        },
        set: (key: string, value: any) => {
          messageStore.set(`devices_${key}`, value);
          // Salva no cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.setBaileysData(id, 'devices', key, value, 3600)
              .catch(err => logger.error('Erro ao salvar devices cache:', err));
          }
        },
        del: (key: string) => {
          messageStore.delete(`devices_${key}`);
          // Remove do cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.deleteBaileysData(id, 'devices', key)
              .catch(err => logger.error('Erro ao deletar devices cache:', err));
          }
        },
        flushAll: () => {
          for (const [key] of messageStore) {
            if (key.startsWith('devices_')) messageStore.delete(key);
          }
          // Limpa cache em background
          if (baileysCache.isEnabled()) {
            cacheUtils.deleteBaileysData(id, 'devices')
              .catch(err => logger.error('Erro ao limpar devices cache:', err));
          }
        }
      };
      
      const groupMetadataCache = new Map();
      
      // **CRIAR SOCKET COM CONFIGURAÇÕES OTIMIZADAS BASEADAS NA EVOLUTION API**
          wsocket = makeWASocket({
            logger: optimizedConfig.logger,
            printQRInTerminal: false,
            browser: optimizedConfig.browser,
            auth: {
              creds: state.creds,
              keys: makeCacheableSignalKeyStore(state.keys, logger.child({ component: 'signal-keys' })),
            },
            version,
            // **CONFIGURAÇÕES AVANÇADAS DE FILTROS (Evolution API)**
            shouldIgnoreJid: (jid) => {
              // Ignorar broadcasts por padrão
              if (isJidBroadcast(jid)) return true;
              
              // Lógica adicional pode ser implementada aqui
              // baseada nas configurações da instância
              return false;
            },
            getMessage: getMessageFromStore,
            
            // **CACHES DE PERFORMANCE (Evolution API)**
            msgRetryCounterCache,
            userDevicesCache,
            cachedGroupMetadata: async (jid) => {
              // Cache simples de metadados de grupo
              if (groupMetadataCache.has(jid)) {
                return groupMetadataCache.get(jid);
              }
              return undefined;
            },
            
            // **CONFIGURAÇÕES DE TIMEOUT OTIMIZADAS**
            connectTimeoutMs: optimizedConfig.connectTimeoutMs,
            defaultQueryTimeoutMs: optimizedConfig.defaultQueryTimeoutMs,
            keepAliveIntervalMs: optimizedConfig.keepAliveIntervalMs,
            retryRequestDelayMs: optimizedConfig.retryRequestDelayMs,
            maxMsgRetryCount: optimizedConfig.maxMsgRetryCount,
            qrTimeout: optimizedConfig.qrTimeout,
            
            // **CONFIGURAÇÕES DE TRANSAÇÃO (Evolution API)**
            transactionOpts: optimizedConfig.transactionOpts,
            
            // **CONFIGURAÇÕES DE PROXY**
            agent: optimizedConfig.agent || proxyAgent,
            fetchAgent: optimizedConfig.agent || proxyAgent,
            
            // **CONFIGURAÇÕES ADICIONAIS DE ESTABILIDADE**
            markOnlineOnConnect: true,
            syncFullHistory: false,
            fireInitQueries: true,
            generateHighQualityLinkPreview: true, // Habilitado para melhor UX
            emitOwnEvents: true, // Necessário para capturar mensagens enviadas (fromMe: true)
            
            // **FUNÇÃO DE PATCH DE MENSAGENS (Evolution API)**
            patchMessageBeforeSending: (message) => {
              // Correção para listas de produtos (Evolution API)
              if (message?.deviceSentMessage?.message?.listMessage?.listType === 2) {
                const patchedMessage = JSON.parse(JSON.stringify(message));
                patchedMessage.deviceSentMessage.message.listMessage.listType = 1;
                return patchedMessage;
              }
              return message;
            }
          });

      // **ADICIONAR SESSÃO AO ARRAY IMEDIATAMENTE**
      // Isso garante que a sessão esteja disponível mesmo antes da conexão ser estabelecida
      const existingSessionIndex = sessions.findIndex(s => s.id === whatsapp.id);
      if (existingSessionIndex === -1) {
        wsocket.id = whatsapp.id;
        wsocket.connectionState = "initializing";
        wsocket.lastActivity = new Date();
        wsocket.isInitializing = true;
        sessions.push(wsocket);
        logger.info(`📝 [${name}] Sessão adicionada ao array durante inicialização`);
      } else {
        // Atualizar sessão existente
        sessions[existingSessionIndex] = wsocket;
        wsocket.id = whatsapp.id;
        wsocket.connectionState = "initializing";
        wsocket.lastActivity = new Date();
        wsocket.isInitializing = true;
        logger.info(`🔄 [${name}] Sessão existente atualizada no array`);
      }

      // **EVENT LISTENERS**
      
      // **CONNECTION UPDATE**
      wsocket.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
        logger.info(`🔄 [${name}] Connection Update: ${connection}`);

        try {
            if (connection === "close") {
              const statusCode = (lastDisconnect?.error as Boom)?.output?.statusCode;
              const errorMessage = lastDisconnect?.error?.message || 'Conexão fechada';
              
              // **TRATAMENTO DE ERROS BASEADO NA EVOLUTION API**
              let shouldReconnect = false;
              let isLogoutDisconnect = false;
              let reconnectDelay = 5000; // delay padrão
              
              switch (statusCode) {
                case DisconnectReason.badSession:
                  logger.error(`❌ [${name}] Sessão inválida detectada - Limpando dados`);
                  shouldReconnect = true;
                  reconnectDelay = 2000;
                  break;
                  
                case DisconnectReason.connectionClosed:
                  logger.warn(`🔌 [${name}] Conexão fechada pelo servidor`);
                  shouldReconnect = true;
                  reconnectDelay = 3000;
                  break;
                  
                case DisconnectReason.connectionLost:
                  logger.warn(`📡 [${name}] Conexão perdida - Tentando reconectar`);
                  shouldReconnect = true;
                  reconnectDelay = 2000;
                  break;
                  
                case DisconnectReason.connectionReplaced:
                  logger.warn(`🔄 [${name}] Conexão substituída por outra sessão`);
                  shouldReconnect = false;
                  break;
                  
                case DisconnectReason.loggedOut:
                  logger.info(`🚪 [${name}] Logout realizado - Não reconectando`);
                  shouldReconnect = false;
                  isLogoutDisconnect = true;
                  break;
                  
                case DisconnectReason.restartRequired:
                  logger.warn(`🔄 [${name}] Restart necessário`);
                  shouldReconnect = true;
                  reconnectDelay = 5000;
                  break;
                  
                case DisconnectReason.timedOut:
                  logger.warn(`⏰ [${name}] Timeout de conexão`);
                  shouldReconnect = true;
                  reconnectDelay = 10000;
                  break;
                  
                case DisconnectReason.multideviceMismatch:
                  logger.error(`📱 [${name}] Incompatibilidade multi-device`);
                  shouldReconnect = true;
                  reconnectDelay = 15000;
                  break;
                  
                default:
                  logger.warn(`❓ [${name}] Código de desconexão desconhecido: ${statusCode}`);
                  shouldReconnect = statusCode !== DisconnectReason.loggedOut;
                  reconnectDelay = 5000;
                  break;
              }
              
              logger.warn(`🔌 [${name}] Conexão fechada. Status: ${statusCode}, Erro: ${errorMessage}, Reconectar: ${shouldReconnect}, Delay: ${reconnectDelay}ms`);
              
              // **USAR SISTEMA DE TRATAMENTO DE ERROS OTIMIZADO**
              handleBaileysError(lastDisconnect?.error);
              
              // **LIMPAR TIMER DE RECONEXÃO ANTERIOR**
              clearReconnectTimer(id);
              
              // **ATUALIZAR STATUS NO BANCO**
              const updateData: any = { status: "DISCONNECTED", qrcode: "" };
              
              // **SE FOR LOGOUT** - Limpar sessão completamente
              if (isLogoutDisconnect) {
                updateData.session = null;
                logger.info(`🧹 [${name}] Logout detectado - Limpando sessão no banco`);
                reconnectAttempts.delete(id);
                resetBaileysFailures(); // Reset contador de falhas
              }
              
              await whatsappUpdate.update(updateData);
            logger.info(`📊 [${name}] Banco atualizado: status=DISCONNECTED, session=${isLogoutDisconnect ? 'LIMPA' : 'MANTIDA'}`);

            // **ENVIAR WEBHOOK**
            await triggerWebhook(id, "status.update", {
              id: id,
              name: name,
              status: "DISCONNECTED",
              qrcode: "",
              updatedAt: new Date().toISOString()
            });

            // **REMOVER SESSÃO DA MEMÓRIA** - Passar flag correta para logout
            removeWbot(id, isLogoutDisconnect);
              
            // **RECONEXÃO ROBUSTA BASEADA NA EVOLUTION API**
            if (shouldReconnect) {
              logger.info(`🔄 [${name}] Iniciando processo de reconexão robusta`);
              
              try {
                // Usar novo serviço de reconexão baseado na Evolution API
                await reconnectionService.startReconnection(
                  id,
                  name,
                  lastDisconnect,
                  async () => {
                    // Callback de reconexão
                    logger.info(`🔄 [${name}] Executando reconexão via serviço robusto`);
                    await initWASocket(whatsapp);
                    
                    // Reset contadores de falhas em caso de sucesso
                    resetBaileysFailures();
                  }
                );
                
              } catch (reconnectError) {
                logger.error(`❌ [${name}] Erro no processo de reconexão robusta: ${reconnectError.message}`);
                
                // Enviar webhook de falha crítica
                await triggerWebhook(id, "connection.failed", {
                  id: id,
                  name: name,
                  reason: "Reconnection service failed",
                  error: reconnectError.message,
                  stats: reconnectionService.getReconnectionStats(id),
                  updatedAt: new Date().toISOString()
                });
              }
            }
          } else if (connection === "connecting") {
            logger.info(`🔄 [${name}] Conectando ao WhatsApp...`);
            
            // **ATUALIZAR STATUS NO BANCO E ENVIAR WEBHOOK PARA OPENING**
            await updateWhatsappStatus(whatsappUpdate, "OPENING", "");
            
            // Atualizar estado da sessão existente no array
            const sessionIndex = sessions.findIndex(s => s.id === whatsapp.id);
            if (sessionIndex !== -1) {
              sessions[sessionIndex].connectionState = connection;
              sessions[sessionIndex].lastActivity = new Date();
              sessions[sessionIndex].isInitializing = true;
              logger.info(`🔄 [${name}] Estado da sessão atualizado para CONNECTING`);
            }
            
          } else if (connection === "open") {
            logger.info(`✅ [${name}] Conectado com sucesso!`);
              
            // **LIMPAR CONTADORES E TIMERS DE RECONEXÃO**
            clearReconnectTimer(id);
            reconnectAttempts.delete(id);
            retriesQrCodeMap.delete(id);
            
            // **RESETAR CONTADORES DE FALHAS DOS SISTEMAS OTIMIZADOS**
            resetBaileysFailures();
            reconnectionManager.reset();
            reconnectionService.resetReconnectionState(id);
            reconnectionService.resetFailuresIfStable(id);
            
            logger.info(`🔧 [${name}] Sistemas otimizados resetados - Modo atual: ${baileysConfigManager.getCurrentMode()}`);
            
            await updateWhatsappStatus(whatsappUpdate, "CONNECTED", "");
              
            // Atualizar estado da sessão existente no array
            const sessionIndex = sessions.findIndex(s => s.id === whatsapp.id);
            if (sessionIndex !== -1) {
              sessions[sessionIndex].connectionState = connection;
              sessions[sessionIndex].lastActivity = new Date();
              sessions[sessionIndex].isInitializing = false;
              logger.info(`🔄 [${name}] Estado da sessão atualizado para CONNECTED`);
            }

            resolve(wsocket);
          }

          if (qr !== undefined) {
            retriesQrCode++;
            retriesQrCodeMap.set(id, retriesQrCode);

            if (retriesQrCode >= CONNECTION_CONFIG.QR_MAX_RETRIES) {
              logger.error(`❌ [${name}] Máximo de tentativas QR atingido (${CONNECTION_CONFIG.QR_MAX_RETRIES})`);
              
              await updateWhatsappStatus(whatsappUpdate, "DISCONNECTED", "");
              
              wsocket.ev.removeAllListeners("connection.update");
              wsocket.ws.close();
              retriesQrCodeMap.delete(id);
              
              reject(new Error(`Máximo de tentativas QR atingido para ${name}`));
              return;
            }

            const startTime = Date.now();
            logger.info(`📱 [${name}] QR Code gerado em ${startTime} (tentativa ${retriesQrCode}/${CONNECTION_CONFIG.QR_MAX_RETRIES})`);
            
            // **ENVIAR WEBHOOKS IMEDIATAMENTE** - Antes de atualizar banco
            logger.info(`🚀 [${name}] Enviando webhooks imediatamente para QR Code`);
            
            // Enviar webhook de status imediatamente
            const statusWebhookStart = Date.now();
            triggerWebhook(id, "status.update", {
              id: id,
              name: name,
              status: "qrcode",
              qrcode: qr,
              updatedAt: new Date().toISOString()
            }).then(() => {
              const statusWebhookEnd = Date.now();
              logger.info(`✅ [${name}] Webhook status.update enviado em ${statusWebhookEnd - statusWebhookStart}ms`);
            }).catch(err => {
              logger.error(`❌ [${name}] Erro ao enviar webhook status: ${err.message}`);
            });

            // Enviar webhook de QR imediatamente
            const qrWebhookStart = Date.now();
            triggerWebhook(id, "qr.update", {
              id: id,
              name: name,
              qrcode: qr,
              status: "qrcode",
              updatedAt: new Date().toISOString()
            }).then(() => {
              const qrWebhookEnd = Date.now();
              logger.info(`✅ [${name}] Webhook qr.update enviado em ${qrWebhookEnd - qrWebhookStart}ms`);
            }).catch(err => {
              logger.error(`❌ [${name}] Erro ao enviar webhook QR: ${err.message}`);
            });

            logger.info(`⚡ [${name}] Webhooks disparados em ${Date.now() - startTime}ms (não-bloqueante)`);

            // **AGORA ATUALIZAR BANCO** - Em paralelo, sem bloquear webhooks
            const dbUpdateStart = Date.now();
            updateWhatsappStatus(whatsappUpdate, "qrcode", qr, true).then(() => {
              const dbUpdateEnd = Date.now();
              logger.info(`💾 [${name}] Banco atualizado em ${dbUpdateEnd - dbUpdateStart}ms`);
            }).catch(err => {
              logger.error(`❌ [${name}] Erro ao atualizar banco: ${err.message}`);
            });

                // Atualizar estado da sessão existente no array
                const sessionIndex = sessions.findIndex(s => s.id === whatsapp.id);
                if (sessionIndex !== -1) {
              sessions[sessionIndex].connectionState = "qr";
              sessions[sessionIndex].lastActivity = new Date();
              sessions[sessionIndex].isInitializing = false;
              logger.info(`🔄 [${name}] Estado da sessão atualizado para QR`);
            }
            
            logger.info(`🏁 [${name}] Processamento QR code completo em ${Date.now() - startTime}ms`);
                }
              } catch (error) {
          logger.error(`❌ [${name}] Erro no connection.update: ${error.message}`);
          Sentry.captureException(error);
            }
          });

      // **CREDENTIALS UPDATE**
          wsocket.ev.on("creds.update", saveState);

      // **EVENT LISTENERS PARA MENSAGENS** - Seguindo padrão do wbot copy.ts

      // **MESSAGES UPSERT** - Com tratamento especial para polls
          wsocket.ev.on("messages.upsert", async (messageEvent) => {
            try {
              // Armazenar mensagens no store para retry
              if (messageEvent.messages) {
                for (const message of messageEvent.messages) {
                  // Ignorar mensagens de grupo se a configuração estiver ativada
                  if (message.key.remoteJid?.endsWith('@g.us')) {
                    logger.debug(`🗑️ [${name}] Mensagem de grupo ignorada: ${message.key.remoteJid}`);
                    continue; // Pular para a próxima mensagem
                  }
                    storeMessage(message);
                   
                   // Processar mapeamento JID/LID para TODAS as mensagens
                if (message.key && message.key.remoteJid) {
                  try {
                    const remoteJid = message.key.remoteJid;
                    
                    // Se a mensagem é de um LID (@lid), registrar o mapeamento
                    if (remoteJid.endsWith('@lid')) {
                      await ContactMappingService.createOrUpdateMapping(
                        id,
                        null, // JID será null inicialmente
                        remoteJid, // LID
                        {
                          name: message.pushName || 'Contato LID',
                          notify: message.pushName
                        }
                      );
                      logger.debug(`📞 [${name}] Mapeamento LID registrado: ${remoteJid}`);
                    }
                    // Para JIDs tradicionais, criar mapeamento correto e tentar buscar LID via Baileys
                    else if (remoteJid.endsWith('@s.whatsapp.net')) {
                      logger.debug(`🔍 [${name}] Processando JID tradicional: ${remoteJid}`);
                      
                      // Primeiro, criar/atualizar mapeamento com JID correto
                      await ContactMappingService.createOrUpdateMapping(
                        id,
                        remoteJid, // JID correto
                        null, // LID será null inicialmente
                        {
                          name: message.pushName || 'Contato JID',
                          notify: message.pushName
                        }
                      );
                      
                      // Depois tentar buscar LID via Baileys para enriquecer o mapeamento
                      const lid = await ContactMappingService.findLidByJid(id, remoteJid);
                      
                      if (lid) {
                        logger.info(`✅ [${name}] Mapeamento automático criado/atualizado: ${remoteJid} <-> ${lid}`);
                      } else {
                        logger.debug(`⚠️ [${name}] Não foi possível encontrar LID para: ${remoteJid}`);
                      }
                    }
                  } catch (mappingError) {
                    logger.debug(`❌ [${name}] Erro ao processar mapeamento: ${mappingError.message}`);
                  }
                }
                  }
              }

              
              // Verificar se há mensagens de poll para descriptografar
              const processedMessageEvent = { ...messageEvent };
              
              if (messageEvent.messages) {
                for (let i = 0; i < messageEvent.messages.length; i++) {
                  const message = messageEvent.messages[i];
                  
                  // Verificar se a mensagem contém uma enquete (poll)
                  if (message.message?.pollCreationMessage || message.message?.pollCreationMessageV2 || message.message?.pollCreationMessageV3) {
                    try {
                      logger.info(`🗳️ Detectada mensagem de poll, enviando dados completos via webhook para instância ${id}`);
                      
                      // Enviar webhook específico para criação de poll com dados completos
                      const pollData = {
                        pollCreationMessage: message.message.pollCreationMessage || message.message.pollCreationMessageV2 || message.message.pollCreationMessageV3,
                        messageKey: message.key,
                        messageInfo: {
                          from: message.key.remoteJid,
                          id: message.key.id,
                          fromMe: message.key.fromMe,
                          timestamp: message.messageTimestamp
                        },
                        phone: message.key.remoteJid?.includes('@s.whatsapp.net') ? message.key.remoteJid.split('@')[0] : null
                      };
                      
                      // Enviar webhook específico para poll criado
                      triggerWebhook(id, "poll.created", pollData);
                      
                    } catch (pollError) {
                      logger.error(`❌ Erro ao processar poll:`, pollError);
                    }
                  }
                  
                  // Verificar se a mensagem contém uma atualização de voto em poll
                  if (message.message?.pollUpdateMessage) {
                    try {
                      logger.info(`🗳️ Detectada atualização de poll (voto), descriptografando para instância ${id}`);
                      
                      const pollUpdate = message.message.pollUpdateMessage;
                      const pollCreationMessageId = pollUpdate.pollCreationMessageKey?.id;
                      
                      if (pollCreationMessageId) {
                        // Buscar a mensagem original da enquete no store
                        const pollCreationKey = `${pollUpdate.pollCreationMessageKey.remoteJid || ''}-${pollCreationMessageId}`;
                        logger.info(`🔍 Buscando poll no store com chave: ${pollCreationKey}`);
                        
                        const pollCreationMessage = messageStore.get(pollCreationKey);
                        
                        if (pollCreationMessage && pollCreationMessage.message) {
                          logger.info(`✅ Mensagem de criação de poll encontrada no store`);
                          
                          // Estruturar os dados corretamente para descriptografia
                          const pollUpdatesArray = [{
                            pollCreationMessageKey: pollUpdate.pollCreationMessageKey,
                            vote: pollUpdate.vote,
                            metadata: pollUpdate.metadata || {},
                            senderTimestampMs: pollUpdate.senderTimestampMs
                          }];
                          
                          logger.info(`📋 Preparando descriptografia com:`, {
                            pollCreationMessagePresent: !!pollCreationMessage,
                            pollUpdatesCount: pollUpdatesArray.length,
                            votePresent: !!pollUpdate.vote,
                            encPayloadPresent: !!pollUpdate.vote?.encPayload
                          });
                          
                          // Descriptografar o voto
                          const decryptedVotes = await decryptPollVoteMessage(
                            pollCreationMessage,
                            pollUpdatesArray
                          );
                          
                          logger.info(`✅ Resultado da descriptografia:`, {
                            pollId: pollCreationMessageId,
                            votesCount: decryptedVotes?.length || 0,
                            decryptedVotes: decryptedVotes
                          });
                          
                          // Dados completos do voto para webhook
                          const pollVoteData = {
                            pollCreationMessageKey: pollUpdate.pollCreationMessageKey,
                            pollUpdateMessage: pollUpdate,
                            decryptedVotes: decryptedVotes || [],
                            voter: {
                              jid: message.key.remoteJid,
                              fromMe: message.key.fromMe
                            },
                            messageInfo: {
                              from: message.key.remoteJid,
                              id: message.key.id,
                              fromMe: message.key.fromMe,
                              timestamp: message.messageTimestamp
                            },
                            pollCreationMessage: pollCreationMessage.message.pollCreationMessage || 
                                               pollCreationMessage.message.pollCreationMessageV2 || 
                                               pollCreationMessage.message.pollCreationMessageV3,
                            phone: message.key.remoteJid?.includes('@s.whatsapp.net') ? message.key.remoteJid.split('@')[0] : null
                          };
                          
                          // Enviar webhook específico para voto em poll descriptografado
                          triggerWebhook(id, "poll.vote", pollVoteData);
                          
                          // Também modificar a mensagem original para incluir os votos descriptografados
                          if (!processedMessageEvent.messages[i].decryptedPollData) {
                            processedMessageEvent.messages[i].decryptedPollData = {
                              votes: decryptedVotes || [],
                              pollCreationMessage: pollCreationMessage.message.pollCreationMessage || 
                                                  pollCreationMessage.message.pollCreationMessageV2 || 
                                                  pollCreationMessage.message.pollCreationMessageV3
                            };
                          }
                          
                        } else {
                          logger.warn(`⚠️ Mensagem de criação de poll não encontrada no store para ID: ${pollCreationMessageId}`);
                          logger.info(`📋 Store atual contém ${messageStore.size} mensagens`);
                          
                          // Listar algumas chaves do store para debug
                          const storeKeys = Array.from(messageStore.keys()).slice(0, 10);
                          logger.info(`🔑 Primeiras 10 chaves do store: ${JSON.stringify(storeKeys)}`);
                          
                          // Tentar buscar no banco ou cache alternativo se disponível
                          // Por enquanto, enviar dados básicos do voto
                          const basicPollVoteData = {
                            pollCreationMessageKey: pollUpdate.pollCreationMessageKey,
                            pollUpdateMessage: pollUpdate,
                            decryptedVotes: [], // Array vazio quando não conseguimos descriptografar
                            voter: {
                              jid: message.key.remoteJid,
                              fromMe: message.key.fromMe
                            },
                            messageInfo: {
                              from: message.key.remoteJid,
                              id: message.key.id,
                              fromMe: message.key.fromMe,
                              timestamp: message.messageTimestamp
                            },
                            warning: "Mensagem de criação de poll não encontrada - votos não descriptografados",
                            phone: message.key.remoteJid?.includes('@s.whatsapp.net') ? message.key.remoteJid.split('@')[0] : null
                          };
                          
                          triggerWebhook(id, "poll.vote.encrypted", basicPollVoteData);
                        }
                      }
                      
                    } catch (pollDecryptError) {
                      logger.error(`❌ Erro ao descriptografar voto de poll:`, pollDecryptError);
                      logger.error(`Stack trace do erro:`, pollDecryptError.stack);
                      
                      // Enviar webhook com erro para o cliente estar ciente
                      const errorPollData = {
                        pollUpdateMessage: message.message.pollUpdateMessage,
                        decryptedVotes: [], // Array vazio em caso de erro
                        error: pollDecryptError.message,
                        messageInfo: {
                          from: message.key.remoteJid,
                          id: message.key.id,
                          fromMe: message.key.fromMe,
                          timestamp: message.messageTimestamp
                        },
                        phone: message.key.remoteJid?.includes('@s.whatsapp.net') ? message.key.remoteJid.split('@')[0] : null
                      };
                      
                      triggerWebhook(id, "poll.vote.error", errorPollData);
                    }
                  }
                }
              }
              
              // Enviar webhook padrão de mensagens (com dados processados)
              triggerWebhook(id, "messages.upsert", processedMessageEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no messages.upsert: ${error.message}`);
            }
          });

      // **MESSAGES UPDATE**
          wsocket.ev.on("messages.update", async (updateEvent) => {
            try {
              triggerWebhook(id, "messages.update", updateEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no messages.update: ${error.message}`);
            }
          });

      // **PRESENCE UPDATE**
          wsocket.ev.on("presence.update", async (presenceEvent) => {
            try {
              triggerWebhook(id, "presence.update", presenceEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no presence.update: ${error.message}`);
            }
          });

      // **GROUPS UPDATE**
          wsocket.ev.on("groups.update", async (groupEvent) => {
            try {
              triggerWebhook(id, "groups.update", groupEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no groups.update: ${error.message}`);
            }
          });

      // **GROUPS UPSERT**
          wsocket.ev.on("groups.upsert", async (groupEvent) => {
            try {
              triggerWebhook(id, "groups.upsert", groupEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no groups.upsert: ${error.message}`);
            }
          });

      // **GROUP PARTICIPANTS UPDATE**
          wsocket.ev.on("group-participants.update", async (participantEvent) => {
            try {
              triggerWebhook(id, "group-participants.update", participantEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no group-participants.update: ${error.message}`);
            }
          });

      // **CALL EVENTS**
          wsocket.ev.on("call", async (callEvent) => {
            try {
              triggerWebhook(id, "call", callEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no call: ${error.message}`);
            }
          });

      // **CHATS UPDATE**
          wsocket.ev.on("chats.update", async (chatEvent) => {
            try {
              triggerWebhook(id, "chats.update", chatEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no chats.update: ${error.message}`);
            }
          });

      // **CONTACTS UPDATE**
          wsocket.ev.on("contacts.update", async (contactEvent) => {
            try {
              triggerWebhook(id, "contacts.update", contactEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no contacts.update: ${error.message}`);
            }
          });

      // **CONTACTS UPSERT**
          wsocket.ev.on("contacts.upsert", async (contactEvent) => {
            try {
               // Processar mapeamento JID/LID para contatos
               if (contactEvent && Array.isArray(contactEvent)) {
                 await ContactMappingService.processContactsUpsert(id, contactEvent);
                 logger.debug(`📞 [${name}] Processados ${contactEvent.length} contatos para mapeamento JID/LID`);
               }
               
              triggerWebhook(id, "contacts.upsert", contactEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no contacts.upsert: ${error.message}`);
            }
          });

      // **BLOCKLIST UPDATE**
          wsocket.ev.on("blocklist.update", async (blockEvent) => {
            try {
              triggerWebhook(id, "blocklist.update", blockEvent);
            } catch (error) {
          logger.error(`❌ [${name}] Erro no blocklist.update: ${error.message}`);
            }
          });

      // **BIND STORE**
          store.bind(wsocket.ev);

        } catch (error) {
      logger.error(`❌ [${whatsapp.name}] Erro fatal na inicialização: ${error.message}`);
          Sentry.captureException(error);
      reject(error);
    }
  });
};

// **CARREGAR TODOS OS WEBHOOKS**
export const loadAllWebhooks = async (): Promise<void> => {
  try {
    const whatsapps = await Whatsapp.findAll({
      attributes: ['id', 'webhookConfig']
    });
    
    for (const whatsapp of whatsapps) {
        if (whatsapp.webhookConfig) {
          webhookMap.set(whatsapp.id, whatsapp.webhookConfig);
          logger.info(`Webhook carregado para instância ${whatsapp.id}: ${whatsapp.webhookConfig}`);
        }
      }

    logger.info(`✅ ${webhookMap.size} webhooks carregados`);
  } catch (error) {
    logger.error(`❌ Erro ao carregar webhooks: ${error.message}`);
  }
};

// **INICIAR TODAS AS SESSÕES**
// Função auxiliar para validar se uma sessão tem dados válidos
const hasValidSessionData = (whatsapp: Whatsapp): boolean => {
  if (!whatsapp.session || whatsapp.session === null) {
    return false;
  }
  
  try {
    const sessionData = JSON.parse(whatsapp.session);
    return sessionData.creds && 
           sessionData.creds.noiseKey && 
           sessionData.creds.signedIdentityKey;
  } catch {
    return false;
  }
};

// Controle de timers para limpeza adequada
const activeTimers = new Set<NodeJS.Timeout>();
const activeIntervals = new Set<NodeJS.Timeout>();

// Wrapper para setTimeout com controle
export const createControlledTimeout = (callback: () => void, delay: number): NodeJS.Timeout => {
  const timer = setTimeout(() => {
    activeTimers.delete(timer);
    callback();
  }, delay);
  activeTimers.add(timer);
  return timer;
};

// Wrapper para setInterval com controle
export const createControlledInterval = (callback: () => void, delay: number): NodeJS.Timeout => {
  const interval = setInterval(callback, delay);
  activeIntervals.add(interval);
  return interval;
};

// Limpar timer específico
export const clearControlledTimeout = (timer: NodeJS.Timeout): void => {
  clearTimeout(timer);
  activeTimers.delete(timer);
};

// Limpar interval específico
export const clearControlledInterval = (interval: NodeJS.Timeout): void => {
  clearInterval(interval);
  activeIntervals.delete(interval);
};

// **FUNÇÃO DE LIMPEZA COMPLETA - SIMULA REBOOT**
export const performCompleteCleanup = async (timeoutMs: number = 10000): Promise<void> => {
  logger.info("🧹 Iniciando limpeza completa do sistema (simulando reboot)...");
  
  // Timeout global para evitar travamento
  const cleanupPromise = new Promise<void>(async (resolve, reject) => {
    try {
      // 1. Fechar todas as conexões WebSocket ativas
      logger.info("🔌 Fechando todas as conexões WebSocket...");
      const activeConnections = [...sessions];
      for (const session of activeConnections) {
        try {
          if (session.ws && typeof session.ws.close === 'function') {
            session.ws.close();
          }
          if (session.end && typeof session.end === 'function') {
            await session.end(undefined);
          }
        } catch (error) {
          logger.debug(`Erro ao fechar conexão ${session.id}: ${error.message}`);
        }
      }
      
      // 2. Limpar array de sessões
      logger.info("📱 Limpando array de sessões...");
      sessions.length = 0;
      
      // 3. Limpar todos os caches e maps
      logger.info("🗑️ Limpando caches e mapas...");
      messageStore.clear();
      webhookMap.clear();
      retriesQrCodeMap.clear();
      webhookRetryCounter.clear();
      
      // 4. Limpar timers e intervalos controlados
      logger.info("⏰ Limpando timers e intervalos pendentes...");
      activeTimers.forEach(timer => clearTimeout(timer));
      activeIntervals.forEach(interval => clearInterval(interval));
      activeTimers.clear();
      activeIntervals.clear();
      
      // 5. Forçar garbage collection se disponível
      if (global.gc) {
        logger.info("🗑️ Executando garbage collection...");
        global.gc();
      }
      
      // 6. Aguardar estabilização
      logger.info("⏳ Aguardando estabilização do sistema...");
      await new Promise(resolve => setTimeout(resolve, 3000));
      
      logger.info("✅ Limpeza completa concluída com sucesso!");
      resolve();
      
    } catch (error) {
      logger.error("❌ Erro durante limpeza completa:", error);
      reject(error);
    }
  });
  
  // Timeout de segurança
  const timeoutPromise = new Promise<void>((_, reject) => {
    createControlledTimeout(() => {
      reject(new Error(`Timeout: Limpeza não concluída em ${timeoutMs}ms`));
    }, timeoutMs);
  });
  
  try {
    await Promise.race([cleanupPromise, timeoutPromise]);
  } catch (error) {
    logger.error("❌ Erro ou timeout durante limpeza completa:", error);
    throw error;
  }
};

// **FUNÇÃO PARA MARCAR TODAS AS INSTÂNCIAS COMO DISCONNECTED**
export const markAllInstancesAsDisconnected = async (): Promise<void> => {
  try {
    logger.info("🔌 Marcando todas as instâncias como DISCONNECTED durante encerramento da API...");
    
    // Buscar todas as instâncias
    const whatsapps = await Whatsapp.findAll();
    
    if (whatsapps.length === 0) {
      logger.info("📱 Nenhuma instância encontrada para marcar como DISCONNECTED");
      return;
    }
    
    // Marcar todas como DISCONNECTED e enviar webhooks
    const updatePromises = whatsapps.map(async (whatsapp) => {
      try {
        // Atualizar status no banco
        await whatsapp.update({ 
          status: "DISCONNECTED", 
          qrcode: "",
          updatedAt: new Date()
        });
        
        // Enviar webhook de status update
        await triggerWebhook(whatsapp.id, "status.update", {
          id: whatsapp.id,
          name: whatsapp.name,
          status: "DISCONNECTED",
          qrcode: "",
          updatedAt: new Date().toISOString()
        });
        
        logger.info(`✅ [${whatsapp.id}] ${whatsapp.name} marcada como DISCONNECTED`);
      } catch (error) {
        logger.error(`❌ [${whatsapp.id}] Erro ao marcar como DISCONNECTED: ${error.message}`);
      }
    });
    
    // Aguardar todas as atualizações
    await Promise.allSettled(updatePromises);
    
    logger.info(`🔌 Todas as ${whatsapps.length} instâncias marcadas como DISCONNECTED`);
    
  } catch (error) {
    logger.error(`❌ Erro ao marcar instâncias como DISCONNECTED: ${error.message}`);
  }
};

export const StartAllWhatsAppsSessions = async (): Promise<void> => {
  logger.info("🚀 Iniciando todas as sessões WhatsApp com melhorias de estabilidade...");
  
  // **EXECUTAR LIMPEZA COMPLETA ANTES DE INICIALIZAR**
  await performCompleteCleanup();
    
  await loadAllWebhooks();
  
  const whatsapps = await Whatsapp.findAll();
    
  if (whatsapps.length === 0) {
    logger.info("📱 Nenhuma instância WhatsApp encontrada");
    return;
  }

  logger.info(`📱 Encontradas ${whatsapps.length} instâncias WhatsApp`);
  
  // Log das configurações aplicadas
  logger.info(`⚙️ Configurações aplicadas:`);
  logger.info(`   - Timeout de conexão: ${CONNECTION_CONFIG.CONNECT_TIMEOUT}ms`);
  logger.info(`   - Timeout de query: ${CONNECTION_CONFIG.DEFAULT_QUERY_TIMEOUT}ms`);
  logger.info(`   - Máx tentativas reconexão: ${CONNECTION_CONFIG.MAX_RECONNECT_ATTEMPTS}`);
  logger.info(`   - Delay sequencial: ${CONNECTION_CONFIG.SEQUENTIAL_INIT_DELAY}ms`);
  logger.info(`   - Proxy habilitado: ${proxyConfig.enabled}`);
  if (proxyConfig.enabled && proxyConfig.host) {
    logger.info(`   - Proxy: ${proxyConfig.host}:${proxyConfig.port}`);
  }
    
  // Separar sessões com dados válidos das que precisam de QR code
  const sessionsWithData = whatsapps.filter(w => hasValidSessionData(w));
  const sessionsWithoutData = whatsapps.filter(w => !hasValidSessionData(w));
  
  logger.info(`⚡ Sessões com dados salvos: ${sessionsWithData.length} (inicialização em lotes)`);
  logger.info(`📱 Sessões sem dados: ${sessionsWithoutData.length} (inicialização sequencial)`);
  
  // **INICIALIZAR SESSÕES COM DADOS SALVOS EM LOTES CONTROLADOS**
  if (sessionsWithData.length > 0) {
    logger.info("🚀 Iniciando sessões com dados salvos em lotes controlados...");
    
    // Processar em lotes menores para melhor estabilidade
    const batches = [];
    
    for (let i = 0; i < sessionsWithData.length; i += CONNECTION_CONFIG.BATCH_SIZE) {
      batches.push(sessionsWithData.slice(i, i + CONNECTION_CONFIG.BATCH_SIZE));
    }
    
    for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
      const batch = batches[batchIndex];
      logger.info(`⚡ Processando lote ${batchIndex + 1}/${batches.length} (${batch.length} sessões)`);
      
      const batchPromises = batch.map(async (whatsapp) => {
        try {
          logger.info(`⚡ Iniciando sessão salva: ${whatsapp.name} (ID: ${whatsapp.id})`);
          await initWASocket(whatsapp);
          logger.info(`✅ Sessão salva conectada: ${whatsapp.name} (ID: ${whatsapp.id})`);
        } catch (error) {
          logger.error(`❌ Erro ao iniciar sessão salva ${whatsapp.name}: ${error.message}`);
          // Não interromper o processo por falha individual
        }
      });
      
      await Promise.allSettled(batchPromises);
      
      // Delay entre lotes para estabilização
      if (batchIndex < batches.length - 1) {
        logger.info(`⏳ Aguardando ${CONNECTION_CONFIG.BATCH_DELAY}ms entre lotes...`);
        await new Promise(resolve => setTimeout(resolve, CONNECTION_CONFIG.BATCH_DELAY));
      }
    }
    
    logger.info(`✅ Sessões com dados salvos processadas: ${sessionsWithData.length}`);
  }
  
  // **INICIALIZAR SESSÕES SEM DADOS DE FORMA SEQUENCIAL**
  if (sessionsWithoutData.length > 0) {
    logger.info("📱 Iniciando sessões sem dados de forma sequencial (uma por vez)...");
    
    for (let i = 0; i < sessionsWithoutData.length; i++) {
      const whatsapp = sessionsWithoutData[i];
      
      try {
        logger.info(`🔄 [${i + 1}/${sessionsWithoutData.length}] Iniciando sessão nova: ${whatsapp.name} (ID: ${whatsapp.id})`);
        
        // Usar inicialização sequencial para sessões sem dados
        await initWASocketSequential(whatsapp);
        
        logger.info(`✅ [${i + 1}/${sessionsWithoutData.length}] Sessão nova processada: ${whatsapp.name}`);
        
      } catch (error) {
        logger.error(`❌ [${i + 1}/${sessionsWithoutData.length}] Erro ao iniciar sessão nova ${whatsapp.name}: ${error.message}`);
        // Continuar com a próxima sessão mesmo em caso de erro
      }
    }
    
    logger.info(`✅ Sessões sem dados processadas sequencialmente: ${sessionsWithoutData.length}`);
  }

  // **RELATÓRIO FINAL**
  const activeSessions = sessions.filter(s => s.connectionState === 'open' || s.connectionState === 'connecting');
  const failedSessions = whatsapps.length - activeSessions.length;
  
  logger.info(`\n📊 RELATÓRIO DE INICIALIZAÇÃO:`);
  logger.info(`   - Total de instâncias: ${whatsapps.length}`);
  logger.info(`   - Sessões ativas: ${activeSessions.length}`);
  logger.info(`   - Sessões com falha: ${failedSessions}`);
  logger.info(`   - Taxa de sucesso: ${((activeSessions.length / whatsapps.length) * 100).toFixed(1)}%`);
  logger.info(`✅ Processo de inicialização concluído.\n`);
};
    
// **SOLICITAR CÓDIGO DE PAREAMENTO**
export const requestPairingCode = async (
  instanceId: number,
  phoneNumber: string
): Promise<{ pairingCode: string; message: string }> => {
  try {
    const session = getWbot(instanceId);

    if (!session) {
      throw new Error(`Sessão ${instanceId} não encontrada`);
    }

    const cleanPhoneNumber = phoneNumber.replace(/\D/g, '');
    
    logger.info(`📱 Solicitando código de pareamento para ${cleanPhoneNumber}`);
    
    const pairingCode = await session.requestPairingCode(cleanPhoneNumber);
    
    // Disparar webhook
    await triggerWebhook(instanceId, "pairing.code", {
      instanceId,
      phoneNumber: cleanPhoneNumber,
      pairingCode,
      timestamp: Date.now()
    });

    logger.info(`✅ Código de pareamento gerado: ${pairingCode}`);

    return {
      pairingCode,
      message: `Código de pareamento gerado com sucesso: ${pairingCode}`
    };
  } catch (error) {
    logger.error(`❌ Erro ao gerar código de pareamento: ${error.message}`);
    throw error;
  }
};