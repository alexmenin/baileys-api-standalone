import {
  AuthenticationCreds,
  AuthenticationState,
  SignalDataTypeMap
} from "@itsukichan/baileys";
import { BufferJSON, initAuthCreds, proto } from "@itsukichan/baileys";
import Whatsapp from "../models/Whatsapp";
import { logger } from "../utils/logger";
import { instanceCache } from "../cache";

const KEY_MAP: { [T in keyof SignalDataTypeMap]: string } = {
  "pre-key": "preKeys",
  session: "sessions",
  "sender-key": "senderKeys",
  "app-state-sync-key": "appStateSyncKeys",
  "app-state-sync-version": "appStateVersions",
  "sender-key-memory": "senderKeyMemory",
  "lid-mapping": "lidMapping"
};

/**
 * Valida dados de sessão baseado na Evolution API
 * @param sessionData Dados da sessão para validar
 * @param instanceName Nome da instância para logs
 * @returns true se os dados são válidos
 */
const validateSessionData = (sessionData: any, instanceName: string): boolean => {
  try {
    if (!sessionData || typeof sessionData !== 'object') {
      logger.warn(`⚠️ [${instanceName}] Dados de sessão inválidos: não é um objeto`);
      return false;
    }
    
    const { creds, keys } = sessionData;
    
    // Validação das credenciais (Evolution API)
    if (!creds || typeof creds !== 'object') {
      logger.warn(`⚠️ [${instanceName}] Credenciais ausentes ou inválidas`);
      return false;
    }
    
    // Validação de campos essenciais das credenciais
    const requiredCredsFields = ['noiseKey', 'signedIdentityKey', 'signedPreKey', 'registrationId'];
    for (const field of requiredCredsFields) {
      if (!creds[field]) {
        logger.warn(`⚠️ [${instanceName}] Campo obrigatório ausente nas credenciais: ${field}`);
        return false;
      }
    }
    
    // Validação das chaves
    if (keys && typeof keys !== 'object') {
      logger.warn(`⚠️ [${instanceName}] Chaves inválidas: não é um objeto`);
      return false;
    }
    
    // Validação adicional baseada na Evolution API
    if (creds.noiseKey && (!creds.noiseKey.private || !creds.noiseKey.public)) {
      logger.warn(`⚠️ [${instanceName}] noiseKey incompleta`);
      return false;
    }
    
    if (creds.signedIdentityKey && (!creds.signedIdentityKey.private || !creds.signedIdentityKey.public)) {
      logger.warn(`⚠️ [${instanceName}] signedIdentityKey incompleta`);
      return false;
    }
    
    logger.debug(`✅ [${instanceName}] Dados de sessão validados com sucesso`);
    return true;
    
  } catch (error) {
    logger.error(`❌ [${instanceName}] Erro na validação de sessão:`, error);
    return false;
  }
};

const authState = async (
  whatsapp: Whatsapp
): Promise<{ state: AuthenticationState; saveState: () => void }> => {
  let creds: AuthenticationCreds;
  let keys: any = {};
  const instanceId = whatsapp.id;
  
  // **CACHE KEY PARA SESSÃO**
  const sessionCacheKey = `session_${instanceId}`;
  const credsCacheKey = `creds_${instanceId}`;
  const keysCacheKey = `keys_${instanceId}`;

  const saveState = async () => {
    try {
      const sessionData = JSON.stringify({ creds, keys }, BufferJSON.replacer, 0);
      
      // Salvar no banco de dados
      await whatsapp.update({ session: sessionData });
      
      // **CACHE DE SESSÃO PARA PERFORMANCE (Evolution API)**
      if (instanceCache.isEnabled()) {
        try {
          // Cache da sessão completa (TTL: 1 hora)
          await instanceCache.set(sessionCacheKey, sessionData, 3600);
          
          // Cache separado das credenciais (TTL: 6 horas)
          await instanceCache.set(credsCacheKey, JSON.stringify(creds, BufferJSON.replacer), 21600);
          
          // Cache das chaves (TTL: 2 horas)
          await instanceCache.set(keysCacheKey, JSON.stringify(keys, BufferJSON.replacer), 7200);
          
          logger.debug(`💾 [${whatsapp.name}] Sessão salva no cache`);
        } catch (cacheError) {
          logger.warn(`⚠️ [${whatsapp.name}] Erro ao salvar sessão no cache:`, cacheError);
        }
      }
      
      // **BACKUP AUTOMÁTICO DE SESSÃO (Evolution API)**
      try {
        await backupSession(whatsapp, sessionData);
      } catch (backupError) {
        logger.warn(`⚠️ [${whatsapp.name}] Erro ao criar backup automático:`, backupError);
      }
      
      logger.debug(`✅ [${whatsapp.name}] Estado de autenticação salvo`);
    } catch (error) {
      logger.error(`❌ [${whatsapp.name}] Erro ao salvar estado de autenticação:`, error);
      throw error;
    }
  };

  // Função debounce para limitar a frequência de chamadas
  const debounce = (func: Function, delay: number) => {
    let timeout: NodeJS.Timeout;
    return (...args: any[]) => {
      clearTimeout(timeout);
      timeout = setTimeout(() => func(...args), delay);
    };
  };

  // Aplicar debounce à função saveState
  const debouncedSaveState = debounce(saveState, 1000); // 1 segundo de debounce

  // **CARREGAMENTO INTELIGENTE DE SESSÃO COM CACHE (Evolution API)**
  let sessionLoaded = false;
  
  // Tentar carregar do cache primeiro (mais rápido)
  if (instanceCache.isEnabled()) {
    try {
      const cachedSession = await instanceCache.get(sessionCacheKey);
      if (cachedSession) {
        logger.debug(`🚀 [${whatsapp.name}] Carregando sessão do cache`);
        const result = JSON.parse(cachedSession, BufferJSON.reviver);
        
        if (validateSessionData(result, whatsapp.name)) {
          creds = result.creds;
          keys = result.keys || {};
          sessionLoaded = true;
          logger.info(`✅ [${whatsapp.name}] Sessão carregada do cache com sucesso`);
        }
      }
    } catch (cacheError) {
      logger.warn(`⚠️ [${whatsapp.name}] Erro ao carregar sessão do cache:`, cacheError);
    }
  }
  
  // Se não carregou do cache, tentar carregar do banco de dados
  if (!sessionLoaded && whatsapp.session && whatsapp.session !== null) {
    try {
      logger.debug(`💾 [${whatsapp.name}] Carregando sessão do banco de dados`);
      const result = JSON.parse(whatsapp.session, BufferJSON.reviver);
      
      if (validateSessionData(result, whatsapp.name)) {
        creds = result.creds;
        keys = result.keys || {};
        sessionLoaded = true;
        
        // Salvar no cache para próximas consultas
        if (instanceCache.isEnabled()) {
          try {
            await instanceCache.set(sessionCacheKey, whatsapp.session, 3600);
            logger.debug(`💾 [${whatsapp.name}] Sessão salva no cache após carregamento do BD`);
          } catch (cacheError) {
            logger.warn(`⚠️ [${whatsapp.name}] Erro ao salvar sessão no cache:`, cacheError);
          }
        }
        
        logger.info(`✅ [${whatsapp.name}] Sessão carregada do banco de dados com sucesso`);
      }
    } catch (parseError) {
      logger.error(`❌ [${whatsapp.name}] Erro ao fazer parse da sessão:`, parseError);
      logger.warn(`🔄 [${whatsapp.name}] Sessão corrompida, será criada nova sessão`);
    }
  }
  
  // Se ainda não carregou, tentar recuperar do backup (Evolution API)
  if (!sessionLoaded) {
    try {
      const backupSessionData = await restoreSessionBackup(whatsapp);
      if (backupSessionData) {
        logger.info(`🔄 [${whatsapp.name}] Tentando recuperar sessão do backup`);
        const result = JSON.parse(backupSessionData, BufferJSON.reviver);
        
        if (validateSessionData(result, whatsapp.name)) {
          creds = result.creds;
          keys = result.keys || {};
          sessionLoaded = true;
          
          // Salvar a sessão recuperada no banco de dados
          await whatsapp.update({ session: backupSessionData });
          
          // E também no cache
          if (instanceCache.isEnabled()) {
            try {
              await instanceCache.set(sessionCacheKey, backupSessionData, 3600);
            } catch (cacheError) {
              logger.warn(`⚠️ [${whatsapp.name}] Erro ao salvar sessão recuperada no cache:`, cacheError);
            }
          }
          
          logger.info(`✅ [${whatsapp.name}] Sessão recuperada do backup com sucesso`);
        }
      }
    } catch (backupError) {
      logger.warn(`⚠️ [${whatsapp.name}] Erro ao tentar recuperar backup:`, backupError);
    }
  }
  
  // Se não conseguiu carregar sessão válida, criar nova
  if (!sessionLoaded) {
    logger.info(`🆕 [${whatsapp.name}] Criando nova sessão de autenticação`);
    creds = initAuthCreds();
    keys = {};
    
    // Limpar cache de sessão inválida
    if (instanceCache.isEnabled()) {
      try {
        await instanceCache.delete(sessionCacheKey);
        await instanceCache.delete(credsCacheKey);
        await instanceCache.delete(keysCacheKey);
        logger.debug(`🧹 [${whatsapp.name}] Cache de sessão limpo`);
      } catch (cacheError) {
        logger.warn(`⚠️ [${whatsapp.name}] Erro ao limpar cache:`, cacheError);
      }
    }
  }

  return {
    state: {
      creds,
      keys: {
        get: (type, ids) => {
          const key = KEY_MAP[type];
          const result = ids.reduce((dict: any, id) => {
            let value = keys[key]?.[id];
            if (value) {
              if (type === "app-state-sync-key") {
                try {
                  value = proto.Message.AppStateSyncKeyData.fromObject(value);
                } catch (error) {
                  logger.warn(`⚠️ [${whatsapp.name}] Erro ao processar app-state-sync-key:`, error);
                  return dict;
                }
              }
              dict[id] = value;
            }
            return dict;
          }, {});
          
          // Log para debugging (apenas em desenvolvimento)
          if (process.env.NODE_ENV === 'development' && Object.keys(result).length > 0) {
            logger.debug(`🔑 [${whatsapp.name}] Carregadas ${Object.keys(result).length} chaves do tipo ${type}`);
          }
          
          return result;
        },
        set: (data: any) => {
          let hasChanges = false;
          
          for (const i in data) {
            const key = KEY_MAP[i as keyof SignalDataTypeMap];
            if (!keys[key]) {
              keys[key] = {};
            }
            
            // Verificar se há mudanças reais antes de salvar
            const currentData = keys[key];
            const newData = data[i];
            
            if (JSON.stringify(currentData) !== JSON.stringify({ ...currentData, ...newData })) {
              Object.assign(keys[key], newData);
              hasChanges = true;
              
              // Log para debugging (apenas em desenvolvimento)
              if (process.env.NODE_ENV === 'development') {
                logger.debug(`🔑 [${whatsapp.name}] Atualizadas chaves do tipo ${i}: ${Object.keys(newData).length} itens`);
              }
            }
          }
          
          // Só salvar se houver mudanças reais
          if (hasChanges) {
            debouncedSaveState();
          }
        }
      }
    },
    saveState
  };
};

/**
 * Função para backup de sessão (Evolution API)
 * @param whatsapp Instância do WhatsApp
 * @param sessionData Dados da sessão para backup
 */
export const backupSession = async (whatsapp: Whatsapp, sessionData: string): Promise<void> => {
  if (!instanceCache.isEnabled()) {
    return;
  }
  
  try {
    const backupKey = `session_backup_${whatsapp.id}`;
    const timestamp = new Date().toISOString();
    
    const backupData = {
      sessionData,
      timestamp,
      instanceName: whatsapp.name,
      instanceId: whatsapp.id
    };
    
    // Backup com TTL de 7 dias
    await instanceCache.set(backupKey, JSON.stringify(backupData), 604800);
    logger.debug(`💾 [${whatsapp.name}] Backup de sessão criado`);
  } catch (error) {
    logger.warn(`⚠️ [${whatsapp.name}] Erro ao criar backup de sessão:`, error);
  }
};

/**
 * Função para recuperar backup de sessão (Evolution API)
 * @param whatsapp Instância do WhatsApp
 * @returns Dados da sessão do backup ou null
 */
export const restoreSessionBackup = async (whatsapp: Whatsapp): Promise<string | null> => {
  if (!instanceCache.isEnabled()) {
    return null;
  }
  
  try {
    const backupKey = `session_backup_${whatsapp.id}`;
    const backupDataStr = await instanceCache.get(backupKey);
    
    if (!backupDataStr) {
      return null;
    }
    
    const backupData = JSON.parse(backupDataStr);
    const backupAge = Date.now() - new Date(backupData.timestamp).getTime();
    
    // Só usar backup se for recente (menos de 24 horas)
    if (backupAge > 86400000) {
      logger.warn(`⚠️ [${whatsapp.name}] Backup de sessão muito antigo (${Math.round(backupAge / 3600000)}h), ignorando`);
      return null;
    }
    
    logger.info(`🔄 [${whatsapp.name}] Restaurando sessão do backup (${Math.round(backupAge / 60000)}min atrás)`);
    return backupData.sessionData;
  } catch (error) {
    logger.warn(`⚠️ [${whatsapp.name}] Erro ao restaurar backup de sessão:`, error);
    return null;
  }
};

/**
 * Função para limpar backups antigos (Evolution API)
 * @param whatsapp Instância do WhatsApp
 */
export const cleanupSessionBackups = async (whatsapp: Whatsapp): Promise<void> => {
  if (!instanceCache.isEnabled()) {
    return;
  }
  
  try {
    const backupKey = `session_backup_${whatsapp.id}`;
    await instanceCache.delete(backupKey);
    logger.debug(`🧹 [${whatsapp.name}] Backup de sessão limpo`);
  } catch (error) {
    logger.warn(`⚠️ [${whatsapp.name}] Erro ao limpar backup de sessão:`, error);
  }
};

export default authState;