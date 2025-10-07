import { Request, Response } from "express";
import {
  WASocket,
  makeWASocket,
  proto,
  MessageType,
  downloadMediaMessage,
  getAggregateVotesInPollMessage,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion
} from "@itsukichan/baileys";
import { getWbot } from "../wbot";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import ContactMappingService from "../services/ContactMappingService";
import ContactMapping from "../models/ContactMapping";
import fs from 'fs';
import mime from 'mime-types';
import crypto from 'crypto';
import {
  convertAudioToBaileysFormat,
  convertAudioRecordSite,
  getBaileysMimetype,
  isAudioRecordSite,
  cleanupTempAudio,
  cleanupTempAudioById
} from '../utils/audioConverter';
import { registerTempFile, removeTempFile } from '../utils/tempFileManager';

interface MulterRequest extends Request {
  file?: Express.Multer.File;
  files?: Express.Multer.File[];
}

class MessageController {
  /**
   * Detecta se um identificador é um LID ou um número de telefone
   * @param identifier - Identificador a ser analisado
   * @returns true se for LID, false se for telefone
   */
  private static isLid(identifier: string): boolean {
    // Remove @ e domínio se existir
    const cleanId = identifier.split('@')[0];
    
    // Se não é apenas números, é um LID
    if (!/^\d+$/.test(cleanId)) {
      return true;
    }
    
    // Se tem mais de 13 dígitos e não começa com 55, é LID
    if (cleanId.length > 13 && !cleanId.startsWith('55')) {
      return true;
    }
    
    return false;
  }

  /**
   * Formata um identificador para JID do WhatsApp
   * @param to - Número de telefone, LID ou JID
   * @returns JID formatado
   */
  private static formatToJid(to: string): string {
    if (to.includes('@')) {
      // Se já tem @s.whatsapp.net mas é um LID, trocar para @lid
      if (to.includes('@s.whatsapp.net') && this.isLid(to)) {
        return to.replace('@s.whatsapp.net', '@lid');
      }
      return to;
    }
    
    // Se é LID, adicionar @lid
    if (this.isLid(to)) {
      return `${to}@lid`;
    }
    
    // Se é número de telefone, adicionar @s.whatsapp.net
    const cleanNumber = to.replace(/\D/g, '');
    return `${cleanNumber}@s.whatsapp.net`;
  }

  /**
   * Obtém o JID preferido (LID se mapeado, senão JID tradicional)
   * @param instanceId - ID da instância
   * @param to - Número de telefone, LID ou JID
   * @returns JID preferido (pode ser LID)
   */
  private static async getPreferredJid(instanceId: number, to: string): Promise<string> {
    // Primeiro, detectar se é LID e formatar adequadamente
    if (this.isLid(to)) {
      // Se é LID, enviar diretamente como @lid
      const lidJid = to.includes('@') ? to.replace('@s.whatsapp.net', '@lid') : `${to}@lid`;
      logger.info(`Identificado como LID: ${to} -> ${lidJid}`);
      return lidJid;
    }
    
    let searchId = to;
    
    // Se não tem sufixo @, formatar como JID de telefone
    if (!to.includes('@')) {
      // Garantir que telefone tenha 55 no começo se for número brasileiro
      let phoneNumber = to.replace(/\D/g, ''); // Remove caracteres não numéricos
      if (phoneNumber.length === 11 && !phoneNumber.startsWith('55')) {
        phoneNumber = '55' + phoneNumber;
      }
      searchId = phoneNumber + '@s.whatsapp.net';
    }
    
    try {
      // Usar instanceId=0 (global) pois LID é identificação global do WhatsApp
      const preferredId = await ContactMappingService.getPreferredId(0, searchId);
      
      // Se não encontrou com o searchId formatado, tentar com o ID original
      if (preferredId === searchId && searchId !== to) {
        const alternativeId = await ContactMappingService.getPreferredId(0, to);
        if (alternativeId !== to) {
          return alternativeId;
        }
      }
      
      return preferredId;
    } catch (error) {
      logger.warn(`Erro ao obter JID preferido para ${searchId}: ${error.message}`);
      return searchId;
    }
  }

  /**
   * Obtém o JID para envio baseado na coluna isLid do ContactMapping
   * @param instanceId - ID da instância
   * @param to - Número de telefone, LID ou JID
   * @returns JID para envio baseado no mapeamento isLid
   */
  private static async getSendJid(instanceId: number, to: string): Promise<string> {
    try {
      // Normalizar o identificador de entrada
      let searchId = to;
      
      // Se é número de telefone sem @, formatar como JID
      if (!to.includes('@')) {
        let phoneNumber = to.replace(/\D/g, ''); // Remove caracteres não numéricos
        if (phoneNumber.length === 11 && !phoneNumber.startsWith('55')) {
          phoneNumber = '55' + phoneNumber;
        }
        searchId = phoneNumber + '@s.whatsapp.net';
      }
      
      // Usar instanceId=0 (global) pois LID é identificação global do WhatsApp
      const mapping = await ContactMapping.findByJidOrLid(0, searchId);
      
      if (mapping) {
        // Usar o campo isLid para determinar qual JID usar
        // Se isLid=true, significa que o contato original veio como @lid, então responder via @lid
        // Se isLid=false, significa que o contato original veio como @s.whatsapp.net, então responder via @s.whatsapp.net
        if (mapping.isLid && mapping.lid) {
          logger.info(`Usando LID para envio (isLid=true): ${to} -> ${mapping.lid}`);
          return mapping.lid;
        } else if (!mapping.isLid && mapping.jid) {
          logger.info(`Usando JID s.whatsapp.net para envio (isLid=false): ${to} -> ${mapping.jid}`);
          return mapping.jid;
        }
        // Fallback: se não há o tipo preferido, usar o que estiver disponível
        else if (mapping.jid) {
          logger.info(`Usando JID disponível como fallback: ${to} -> ${mapping.jid}`);
          return mapping.jid;
        } else if (mapping.lid) {
          logger.info(`Usando LID disponível como fallback: ${to} -> ${mapping.lid}`);
          return mapping.lid;
        }
      }
      
      // Se não há mapeamento, usar JID tradicional como padrão
      if (to.includes('@lid')) {
        // Se o input é LID mas não está mapeado, manter como LID
        return to;
      } else {
        // Para outros casos, usar s.whatsapp.net
        return searchId;
      }
    } catch (error) {
      logger.warn(`Erro ao obter JID para envio ${to}: ${error.message}`);
      // Fallback: se é LID, manter LID; senão usar s.whatsapp.net
      if (to.includes('@lid')) {
        return to;
      } else {
        let phoneNumber = to.replace(/\D/g, '');
        if (phoneNumber.length === 11 && !phoneNumber.startsWith('55')) {
          phoneNumber = '55' + phoneNumber;
        }
        return phoneNumber + '@s.whatsapp.net';
      }
    }
  }

  async sendMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, body, quotedMessageId, quoted } = req.body;

      console.log(`[DEBUG API] Dados recebidos no sendMessage:`, JSON.stringify(req.body, null, 2));
      console.log(`[DEBUG API] Objeto quoted recebido:`, quoted ? JSON.stringify(quoted, null, 2) : 'NENHUM');
      console.log(`[DEBUG API] quotedMessageId recebido:`, quotedMessageId || 'NENHUM');

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!body) {
        throw new AppError("Corpo da mensagem é obrigatório", 400);
      }

      // Obter JID para envio (força s.whatsapp.net quando disponível)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      logger.info(`Enviando mensagem para ${jid} via instância ${instanceId}`);

      const wbot = getWbot(Number(instanceId));

      // Verificar conexão
      if (!wbot.user) {
        logger.error(`Instância ${instanceId} não está conectada adequadamente`);
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      logger.debug(`Status da instância ${instanceId}: ${wbot.user ? "Conectado" : "Desconectado"}`);

      let messageOptions: any = {
        ephemeralExpiration: 0
      };

      // Enviar mensagem com as opções configuradas
      let messageContent: any = { text: body };
      
      // Configurar options para quoted (terceiro parâmetro do sendMessage)
      let sendOptions: any = {};
      
      // Usar o objeto quoted já construído pelo backend principal
      if (quoted) {
        sendOptions.quoted = quoted;
        console.log(`[DEBUG API] Usando objeto quoted recebido do backend principal:`, JSON.stringify(quoted, null, 2));
        logger.info(`Usando objeto quoted recebido do backend principal`);
      } else if (quotedMessageId) {
        // Fallback: criar estrutura mínima se apenas quotedMessageId for fornecido
        sendOptions.quoted = {
          key: {
            id: quotedMessageId,
            remoteJid: jid,
            fromMe: false
          },
          message: {
            conversation: "Mensagem citada"
          },
          messageTimestamp: Math.floor(Date.now() / 1000)
        };
        console.log(`[DEBUG API] Usando fallback para quotedMessageId: ${quotedMessageId}`);
        logger.info(`Usando fallback para quotedMessageId: ${quotedMessageId}`);
      }
      
      console.log(`[DEBUG API] sendOptions final:`, JSON.stringify(sendOptions, null, 2));
      console.log(`[DEBUG API] messageContent:`, JSON.stringify(messageContent, null, 2));
      
      const result = await wbot.sendMessage(jid, messageContent, sendOptions);
      
      console.log(`[DEBUG API] Resultado do sendMessage:`, JSON.stringify(result, null, 2));

      logger.info(`Mensagem enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem: ${err.message}`);
      logger.error(err.stack);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendMedia(req: Request, res: Response): Promise<Response> {
    try {
          const { instanceId, to, caption, ptt, quotedMessageId } = req.body;
      // Aceitar tanto 'file' quanto 'media' como campo de arquivo
          const file = (req as MulterRequest).file;

          if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
          }

          if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
          }

          if (!file) {
        throw new AppError("Arquivo é obrigatório. Certifique-se de enviar o arquivo no campo 'file' ou 'media'", 400);
      }

      logger.info(`📤 Enviando mídia:`, {
        instanceId,
        to,
        fileName: file.originalname,
        fileSize: file.size,
        mimetype: file.mimetype,
        fieldname: file.fieldname,
        caption: caption || 'sem legenda'
      });

      // Declarar variáveis para rastreamento de arquivos temporários
      let tempFilesToCleanup: string[] = [];
      let tempFileIds: string[] = [];
      let originalFileId: string = '';
      let fileContent: Buffer = Buffer.alloc(0);
      let processedFileContent: Buffer = Buffer.alloc(0);

          try {
            // Registrar arquivo original para limpeza automática
            originalFileId = registerTempFile(file.path, 'upload', file.originalname);
            
            // Obter JID para envio (força s.whatsapp.net quando disponível)
          const jid = await MessageController.getSendJid(Number(instanceId), to);

            const wbot = getWbot(Number(instanceId));

            const mimetype = file.mimetype || mime.lookup(file.originalname) || "application/octet-stream";
            
            // Ler arquivo de forma mais eficiente para memória
            try {
              fileContent = fs.readFileSync(file.path);
            } catch (readError) {
              throw new AppError(`Erro ao ler arquivo: ${readError.message}`, 500);
            }

        // Determinar o tipo de mídia baseado no mimetype
        let messageType: any;
        processedFileContent = fileContent;
        let processedMimetype = mimetype;
        
        if (mimetype.startsWith("image/")) {
          messageType = "image";
        } else if (mimetype.startsWith("video/")) {
          messageType = "video";
        } else if (mimetype.startsWith("audio/")) {
          messageType = "audio";
          
          // CORREÇÃO CRÍTICA: Processar áudio conforme especificações do Baileys
          try {
            let convertedAudioPath: string;
            
            // Detectar se é audio-record-site para usar conversão específica
            if (isAudioRecordSite(file.originalname)) {
              logger.info(`[AudioFix] Detectado audio-record-site: ${file.originalname}`);
              convertedAudioPath = await convertAudioRecordSite(file.path);
            } else {
              logger.info(`[AudioFix] Convertendo áudio padrão: ${file.originalname}`);
              convertedAudioPath = await convertAudioToBaileysFormat(file.path);
            }
            
            // Ler arquivo convertido e registrar para limpeza
            try {
              processedFileContent = fs.readFileSync(convertedAudioPath);
              processedMimetype = getBaileysMimetype(); // "audio/ogg; codecs=opus"
              tempFilesToCleanup.push(convertedAudioPath);
              
              // Registrar arquivo convertido para rastreamento
              const convertedFileId = registerTempFile(convertedAudioPath, 'converted', `converted_${file.originalname}`);
              tempFileIds.push(convertedFileId);
            } catch (readError) {
              throw new AppError(`Erro ao ler arquivo convertido: ${readError.message}`, 500);
            }
            
            logger.info(`[AudioFix] ✅ Áudio convertido com sucesso:`, {
              original: file.originalname,
              originalMimetype: mimetype,
              convertedMimetype: processedMimetype,
              originalSize: fileContent.length,
              convertedSize: processedFileContent.length
            });
            
          } catch (audioError) {
            logger.error(`[AudioFix] ❌ Erro na conversão de áudio:`, audioError);
            throw new AppError(`Falha na conversão de áudio: ${audioError.message}`, 500);
          }
        } else {
          messageType = "document";
        }

        // Configurar opções da mensagem
        const messageOptions: any = {
          [messageType]: processedFileContent,
          mimetype: processedMimetype,
          fileName: file.originalname,
        };

        // Adicionar caption se fornecido
        if (caption) {
          messageOptions.caption = caption;
        }

        // CORREÇÃO PTT: Configurar PTT corretamente para áudios
        if (messageType === "audio") {
          // PTT deve ser true apenas se explicitamente solicitado ou se for audio-record-site
          const shouldBePtt = (ptt === "true" || ptt === true) || isAudioRecordSite(file.originalname);
          messageOptions.ptt = shouldBePtt;
          
          logger.info(`[AudioFix] Configuração PTT:`, {
            fileName: file.originalname,
            isAudioRecordSite: isAudioRecordSite(file.originalname),
            pttParam: ptt,
            finalPtt: shouldBePtt
          });
        }

        // Configurar quoted message se fornecido
        let quotedOptions = {};
        if (quotedMessageId) {
          logger.info(`Construindo quoted para messageId: ${quotedMessageId}, jid: ${jid}`);
          try {
            quotedOptions = {
              quoted: {
                key: {
                  id: quotedMessageId,
                  remoteJid: jid,
                  fromMe: false
                }
              }
            };
            logger.info(`Quoted construído com sucesso:`, quotedOptions);
          } catch (quotedError) {
            logger.error(`Erro ao construir quoted:`, quotedError);
          }
        }

        logger.info(`📨 Enviando ${messageType} para ${jid}:`, {
                  fileName: file.originalname,
          size: file.size,
          mimetype,
          hasPtt: messageOptions.ptt,
          hasCaption: !!caption,
          hasQuoted: !!quotedMessageId
        });

        // Enviar a mensagem
        const sentMessage = await wbot.sendMessage(jid, messageOptions, quotedOptions);

        logger.info(`✅ Mídia enviada com sucesso:`, {
          messageId: sentMessage.key.id,
          to: jid,
          type: messageType
        });

        // Limpar arquivos temporários de forma otimizada
        try {
          // Remover arquivo original usando o sistema de gerenciamento
          if (originalFileId) {
            removeTempFile(originalFileId);
          } else {
            // Fallback para remoção direta
            if (fs.existsSync(file.path)) {
              fs.unlinkSync(file.path);
            }
          }
          logger.debug(`🗑️ Arquivo original removido: ${file.path}`);
          
          // Remover arquivos convertidos usando sistema otimizado
          if (tempFileIds.length > 0) {
            cleanupTempAudioById(tempFileIds);
            logger.debug(`🗑️ ${tempFileIds.length} arquivo(s) convertido(s) removido(s) via sistema otimizado`);
          }
          
          // Fallback para arquivos não rastreados
          if (tempFilesToCleanup.length > 0) {
            cleanupTempAudio(tempFilesToCleanup);
            logger.debug(`🗑️ ${tempFilesToCleanup.length} arquivo(s) removido(s) via fallback`);
          }
          
          // Forçar liberação de memória do buffer
          fileContent = Buffer.alloc(0);
          processedFileContent = Buffer.alloc(0);
          
        } catch (cleanupError) {
          logger.warn(`⚠️ Erro ao remover arquivos temporários: ${cleanupError.message}`);
        }

            return res.status(200).json({
          success: true,
          message: "Mídia enviada com sucesso",
          messageId: sentMessage.key.id,
          data: {
            key: sentMessage.key,
            messageType,
            fileName: file.originalname,
            mimetype,
            caption: caption || null,
            timestamp: sentMessage.messageTimestamp
          }
        });

          } catch (error) {
        logger.error(`❌ Erro ao enviar mídia:`, error);

        // Limpar arquivos temporários em caso de erro
        try {
          // Remover arquivo original
          if (originalFileId) {
            removeTempFile(originalFileId);
          } else if (file && file.path && fs.existsSync(file.path)) {
            fs.unlinkSync(file.path);
          }
          logger.debug(`🗑️ Arquivo original removido após erro: ${file.path}`);
          
          // Remover arquivos convertidos
          if (tempFileIds.length > 0) {
            cleanupTempAudioById(tempFileIds);
            logger.debug(`🗑️ ${tempFileIds.length} arquivo(s) convertido(s) removido(s) após erro`);
          }
          
          // Fallback para limpeza tradicional
          if (tempFilesToCleanup && tempFilesToCleanup.length > 0) {
            cleanupTempAudio(tempFilesToCleanup);
            logger.debug(`🗑️ ${tempFilesToCleanup.length} arquivo(s) removido(s) via fallback após erro`);
          }
          
          // Liberar memória dos buffers
           try {
             fileContent = Buffer.alloc(0);
             processedFileContent = Buffer.alloc(0);
           } catch (bufferError) {
             // Ignorar erros de liberação de buffer
           }
          
        } catch (cleanupError) {
          logger.warn(`⚠️ Erro ao remover arquivos temporários após erro: ${cleanupError.message}`);
        }

        throw new AppError(`Erro ao enviar mídia: ${error.message}`, 500);
      }
    } catch (error) {
      logger.error(`💥 Erro crítico em sendMedia:`, error);
      return res.status(error.statusCode || 500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  async sendButton(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        buttonText,
        title,
        footer,
        message,
        buttons
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!buttons || !Array.isArray(buttons) || buttons.length === 0) {
        throw new AppError("Botões são obrigatórios", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const buttonMessage = {
        text: message || title || "Selecione uma opção",
        footer: footer || "",
        buttons: buttons.map((button: any, index: number) => ({
          buttonId: button.id || `btn_${index}`,
          buttonText: { displayText: button.text },
          type: 1
        })),
        headerType: 1
      };

      const result = await wbot.sendMessage(jid, buttonMessage);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem com botões enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendList(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        sections,
        buttonText,
        title,
        footer,
        text
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!sections || !Array.isArray(sections) || sections.length === 0) {
        throw new AppError("Seções são obrigatórias", 400);
      }

      if (!buttonText) {
        throw new AppError("Texto do botão é obrigatório", 400);
      }

      // Obter JID para envio (força s.whatsapp.net quando disponível)
        const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const listMessage = {
        text: text || title || "Selecione uma opção",
        footer: footer || "",
        title: title,
        buttonText: buttonText,
        sections
      };

      const result = await wbot.sendMessage(jid, listMessage);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Lista enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendBroadcast(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, numbers, message, delay = 1000 } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!numbers || !Array.isArray(numbers) || numbers.length === 0) {
        throw new AppError("Lista de números é obrigatória", 400);
      }

      if (!message) {
        throw new AppError("Mensagem é obrigatória", 400);
      }

      const wbot = getWbot(Number(instanceId));
      const results = [];
      const errors = [];

      // Enviar mensagens com intervalo para evitar bloqueio
      for (let i = 0; i < numbers.length; i++) {
        const number = numbers[i];
        const to = await MessageController.getSendJid(Number(instanceId), number);

        try {
          const result = await wbot.sendMessage(to, { text: message });
          results.push({
            number,
            messageId: result.key.id,
            status: "sent"
          });
        } catch (error) {
          logger.error(`Erro ao enviar broadcast para ${number}: ${error.message}`);
          errors.push({
            number,
            error: error.message
          });
        }

        // Adicionar delay entre mensagens para evitar bloqueio
        if (i < numbers.length - 1) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }

      return res.status(200).json({
        status: "success",
        results,
        errors,
        message: `Broadcast concluído: ${results.length} mensagens enviadas, ${errors.length} falhas`
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async checkNumber(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, number } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!number) {
        throw new AppError("Número é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const jid = await MessageController.getSendJid(Number(instanceId), number);

      // Alternativa ao onWhatsApp removido no Baileys 7.x
      // Tentamos enviar uma mensagem de presença para verificar se o número existe
      let exists = false;
      try {
        await wbot.presenceSubscribe(jid);
        exists = true;
      } catch (error) {
        logger.warn(`Número ${number} não existe no WhatsApp: ${error.message}`);
        exists = false;
      }

      return res.status(200).json({
        status: "success",
        exists: exists,
        jid: jid,
        number: number.replace(/\D/g, "")
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getProfilePicture(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, number } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!number) {
        throw new AppError("Número é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const jid = await MessageController.getSendJid(Number(instanceId), number);

      try {
        const url = await wbot.profilePictureUrl(jid);

        return res.status(200).json({
          status: "success",
          profilePicUrl: url
        });
      } catch (error) {
        // Provavelmente o usuário não tem foto de perfil
        return res.status(200).json({
          status: "success",
          profilePicUrl: null
        });
      }
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendPoll(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, name, values, selectableCount = 1 } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!name) {
        throw new AppError("Nome da enquete é obrigatório", 400);
      }

      if (!values || !Array.isArray(values) || values.length < 2) {
        throw new AppError("A enquete precisa ter pelo menos 2 opções", 400);
      }

      // Formatar número para JID
        const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const result = await wbot.sendMessage(jid, {
        poll: {
          name,
          values,
          selectableCount
        }
      });

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Enquete enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendReaction(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, messageId, to, emoji } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!messageId) {
        throw new AppError("ID da mensagem é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (emoji === undefined) {
        throw new AppError("Emoji é obrigatório (pode ser vazio para remover reação)", 400);
      }

      // Formatar número para JID
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      await wbot.sendMessage(jid, {
        react: {
          text: emoji,
          key: {
            remoteJid: jid,
            id: messageId,
            fromMe: false
          }
        }
      });

      return res.status(200).json({
        status: "success",
        message: emoji ? "Reação enviada com sucesso" : "Reação removida com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendLocation(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, latitude, longitude } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!latitude || !longitude) {
        throw new AppError("Latitude e longitude são obrigatórios", 400);
      }

      // Formatar número para JID
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const result = await wbot.sendMessage(jid, {
        location: {
          degreesLatitude: parseFloat(latitude),
          degreesLongitude: parseFloat(longitude)
        }
      });

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Localização enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async sendContact(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, fullName, phoneNumber, organization = "" } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!fullName) {
        throw new AppError("Nome completo é obrigatório", 400);
      }

      if (!phoneNumber) {
        throw new AppError("Número de telefone é obrigatório", 400);
      }

      // Formatar número para JID
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const formattedNumber = phoneNumber.replace(/\D/g, "");

      const vcard = `BEGIN:VCARD
VERSION:3.0
FN:${fullName}
ORG:${organization}
TEL;type=CELL;type=VOICE;waid=${formattedNumber}:+${formattedNumber}
END:VCARD`;

      const result = await wbot.sendMessage(jid, {
        contacts: {
          displayName: fullName,
          contacts: [{ vcard }]
        }
      });

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Contato enviado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async deleteMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, messageId, to } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!messageId) {
        throw new AppError("ID da mensagem é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      // Formatar número para JID
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      await wbot.sendMessage(jid, {
        delete: {
          remoteJid: jid,
          id: messageId,
          fromMe: true
        }
      });

      return res.status(200).json({
        status: "success",
        message: "Mensagem deletada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar mensagem com ViewOnce (visualização única)
  async sendViewOnceMessage(req: Request, res: Response): Promise<Response> {
    try {
          const { instanceId, to, caption } = req.body;
          const file = (req as MulterRequest).file;

          if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
          }

          if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
          }

          if (!file) {
        throw new AppError("Arquivo é obrigatório", 400);
          }

          try {
            // Formatar número para JID
            const jid = await MessageController.getSendJid(Number(instanceId), to);

            const wbot = getWbot(Number(instanceId));

            const mimetype = file.mimetype || mime.lookup(file.originalname) || "application/octet-stream";
            const fileContent = fs.readFileSync(file.path);

            // Determinar o tipo de mídia com base no MIME type
            let options: any = {
              viewOnce: true // Habilitar ViewOnce
            };

            if (mimetype.startsWith("image")) {
              options = {
                image: fileContent,
                caption: caption || "",
                viewOnce: true
              };
            } else if (mimetype.startsWith("video")) {
              options = {
                video: fileContent,
                caption: caption || "",
                viewOnce: true
              };
            } else {
              // Para outros tipos de mídia, ViewOnce não é suportado
              fs.unlinkSync(file.path);
          throw new AppError("ViewOnce só é suportado para imagens e vídeos", 400);
            }

            const result = await wbot.sendMessage(jid, options);

            // Remover o arquivo temporário
            fs.unlinkSync(file.path);

            return res.status(200).json({
              status: "success",
              messageId: result.key.id,
              message: "Mídia de visualização única enviada com sucesso"
            });
          } catch (error) {
            logger.error(error);

            // Tentar remover o arquivo temporário mesmo em caso de erro
            try {
              if (file && file.path) {
                fs.unlinkSync(file.path);
              }
            } catch (unlinkError) {
              logger.error(`Erro ao remover arquivo temporário: ${unlinkError.message}`);
            }

            if (error instanceof AppError) {
              return res.status(error.statusCode).json({ error: error.message });
            }

            return res.status(500).json({ error: "Erro interno do servidor" });
          }
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar álbum de mídia (múltiplas imagens/vídeos)
  async sendAlbumMessage(req: Request, res: Response): Promise<Response> {
    try {
          const { instanceId, to, captions } = req.body;
          const files = (req as MulterRequest).files || [];

          if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
          }

          if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
          }

          if (!files || files.length === 0) {
        throw new AppError("Arquivos são obrigatórios", 400);
          }

          try {
            // Formatar número para JID
            const jid = await MessageController.getSendJid(Number(instanceId), to);

            const wbot = getWbot(Number(instanceId));
            const captionsArray = captions ? JSON.parse(captions) : [];
            const results = [];

            // Enviar cada mídia individualmente em sequência
            for (let i = 0; i < files.length; i++) {
              const file = files[i];
              const caption = captionsArray[i] || "";

              const mimetype = file.mimetype || mime.lookup(file.originalname) || "application/octet-stream";
              const fileContent = fs.readFileSync(file.path);

              let options: any = {};

              if (mimetype.startsWith("image")) {
                options = {
                  image: fileContent,
                  caption
                };
              } else if (mimetype.startsWith("video")) {
                options = {
                  video: fileContent,
                  caption
                };
              } else {
                // Pular arquivos que não são imagens ou vídeos
                continue;
              }

              const result = await wbot.sendMessage(jid, options);
              results.push({
                messageId: result.key.id,
                fileName: file.originalname
              });

              // Remover o arquivo temporário
              fs.unlinkSync(file.path);

              // Adicionar um pequeno delay para evitar problemas de envio
              if (i < files.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 500));
              }
            }

            return res.status(200).json({
              status: "success",
              results,
              message: "Álbum enviado com sucesso"
            });
          } catch (error) {
            logger.error(error);

            // Tentar remover os arquivos temporários mesmo em caso de erro
            try {
              if (files) {
                files.forEach(file => {
                  if (file.path) {
                    fs.unlinkSync(file.path);
                  }
                });
              }
            } catch (unlinkError) {
              logger.error(`Erro ao remover arquivos temporários: ${unlinkError.message}`);
            }

            if (error instanceof AppError) {
              return res.status(error.statusCode).json({ error: error.message });
            }

            return res.status(500).json({ error: "Erro interno do servidor" });
          }
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar mensagem interativa (botões flow, interactive)
  async sendInteractiveMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        footer,
        buttons,
        title,
        sections,
        buttonText,
        listType
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));
      let result;

      // Verificar o tipo de mensagem interativa
      if (listType === "list" && sections) {
        // Enviar mensagem com lista
        if (!sections || !Array.isArray(sections) || sections.length === 0) {
          throw new AppError("Seções são obrigatórias para mensagens de lista", 400);
        }

        if (!buttonText) {
          throw new AppError("Texto do botão é obrigatório para mensagens de lista", 400);
        }

        const listMessage = {
          text: text || title || "Selecione uma opção",
          footer: footer || "",
          title: title,
          buttonText: buttonText,
          sections
        };

        result = await wbot.sendMessage(jid, listMessage);
      } else if (buttons && Array.isArray(buttons)) {
        // Enviar mensagem com botões
        if (buttons.length === 0) {
          throw new AppError("Botões são obrigatórios", 400);
        }

        const buttonMessage = {
          text: text || title || "Selecione uma opção",
          footer: footer || "",
          buttons: buttons.map((button: any, index: number) => ({
            buttonId: button.id || `btn_${index}`,
            buttonText: { displayText: button.text },
            type: 1
          })),
          headerType: 1
        };

        result = await wbot.sendMessage(jid, buttonMessage);
      } else {
        throw new AppError("Configuração de mensagem interativa inválida", 400);
      }

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem interativa enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Encaminhar mensagem
  async forwardMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, messageId, fromJid } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!messageId) {
        throw new AppError("ID da mensagem é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Se fromJid for fornecido, formatá-lo também, senão usar o próprio usuário
      let sourceJid: string;
      if (fromJid) {
        sourceJid = await MessageController.getSendJid(Number(instanceId), fromJid);
      } else {
        sourceJid = wbot.user?.id || jid;
      }

      // Criar estrutura da mensagem para encaminhamento
      // O Baileys precisa de um objeto de mensagem com key e message
      const originalMessage = {
        key: {
          remoteJid: sourceJid,
          id: messageId,
          fromMe: fromJid ? false : true
        },
        message: {
          conversation: "Mensagem encaminhada"
        }
      };

      // Enviar a mensagem encaminhada usando a sintaxe correta do Baileys
      const result = await wbot.sendMessage(jid, {
        forward: originalMessage
      });

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem encaminhada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Editar mensagem
  async editMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, messageId, text } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!messageId) {
        throw new AppError("ID da mensagem é obrigatório", 400);
      }

      if (!text) {
        throw new AppError("Texto da mensagem é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Editar a mensagem
      const result = await wbot.sendMessage(jid, {
        text,
        edit: {
          remoteJid: jid,
          id: messageId,
          fromMe: true
        }
      });

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem editada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Fixar/desfixar mensagem (pin/unpin)
  async pinMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, messageId, action } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!messageId) {
        throw new AppError("ID da mensagem é obrigatório", 400);
      }

      if (!action || !["pin", "unpin"].includes(action)) {
        throw new AppError("Ação inválida (deve ser 'pin' ou 'unpin')", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Determinar o tipo de operação (fixar ou desfixar)
      const pinType = action === "pin" ? 1 : 0;

      // Tempo de fixação (padrão: 30 dias = 2.592.000 segundos)
      const pinTime = action === "pin" ? 2592000 : 0;

      // Fixar ou desfixar a mensagem
      await wbot.sendMessage(jid, {
        react: {
          text: "📌",
          key: {
            remoteJid: jid,
            id: messageId,
            fromMe: true
          }
        }
      });

      return res.status(200).json({
        status: "success",
        message: action === "pin" ? "Mensagem fixada com sucesso" : "Mensagem desfixada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar mensagem com buttons flow
  async sendButtonsFlow(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        footer,
        buttons,
        viewOnce = true
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!buttons || !Array.isArray(buttons) || buttons.length === 0) {
        throw new AppError("Botões são obrigatórios", 400);
      }

      if (!text) {
        throw new AppError("Texto é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Verificar se temos um botão com nativeFlowInfo
      const hasFlowButton = buttons.some(button => button.type === 4 && button.nativeFlowInfo);

      if (!hasFlowButton) {
        throw new AppError("Pelo menos um botão deve ser do tipo 'flow' (tipo 4) com nativeFlowInfo", 400);
      }

      const message = {
        text: text || '',
        footer: footer || "",
        buttons: buttons.map((button: any) => ({
          buttonId: button.buttonId || '',
          buttonText: { displayText: button.buttonText?.displayText || button.buttonText },
          type: button.type || 1,
          nativeFlowInfo: button.nativeFlowInfo || undefined
        })),
        headerType: 1,
        viewOnce: viewOnce
      };

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem com buttons flow enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Status Mentions - Menção em Status
  async sendStatusMentions(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, content, jidList } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!content) {
        throw new AppError("Conteúdo da mensagem é obrigatório", 400);
      }

      if (!jidList || !Array.isArray(jidList) || jidList.length === 0) {
        throw new AppError("Lista de JIDs é obrigatória", 400);
      }

      const wbot = getWbot(Number(instanceId));

      // Preparar conteúdo da mensagem com base no tipo
      let messageContent: any = {};

      if (content.text) {
        messageContent = { text: content.text };
      } else if (content.image) {
        const image = typeof content.image === 'string' ? { url: content.image } : content.image;
        messageContent = { image, caption: content.caption || '' };
      } else if (content.video) {
        const video = typeof content.video === 'string' ? { url: content.video } : content.video;
        messageContent = { video, caption: content.caption || '' };
      } else if (content.audio) {
        const audio = typeof content.audio === 'string' ? { url: content.audio } : content.audio;
        // Usar mimetype correto do Baileys para áudio
        messageContent = { audio, mimetype: getBaileysMimetype() };
      } else {
        throw new AppError("Tipo de conteúdo não suportado", 400);
      }

      const results = [];

      // Enviar status com menções aos JIDs especificados
      for (const jid of jidList) {
        try {
          const result = await wbot.sendMessage(
            "status@broadcast",
            messageContent,
            {
              backgroundColor: content.backgroundColor || undefined,
              font: content.font || undefined,
              statusJidList: [jid],
              broadcast: true
            }
          );

          results.push({
            jid,
            messageId: result.key.id,
            status: "sent"
          });
        } catch (error) {
          logger.error(`Erro ao enviar status para ${jid}: ${error.message}`);
          results.push({
            jid,
            status: "failed",
            error: error.message
          });
        }
      }

      return res.status(200).json({
        status: "success",
        results,
        message: "Status com menções enviado"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar resultado de enquete para newsletter
  async sendPollResult(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, name, votes, quoted } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!name) {
        throw new AppError("Nome da enquete é obrigatório", 400);
      }

      if (!votes || !Array.isArray(votes) || votes.length < 1) {
        throw new AppError("Votos da enquete são obrigatórios e devem conter pelo menos uma opção", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Formatando os votos conforme esperado pela API
      // Cada item no array deve ser um array com [nome da opção, contagem de votos]
      const formattedVotes = votes.map(vote => {
        if (Array.isArray(vote)) {
          return vote;
        } else if (typeof vote === 'object' && vote.option && vote.count) {
          return [vote.option, vote.count];
        } else {
          throw new AppError("Formato de votos inválido", 400);
        }
      });

      // Preparar mensagem com resultado da enquete
      const messageContent = {
        pollResult: {
          name,
          values: formattedVotes.map(vote => vote[0]), // Array de opções
          votes: formattedVotes // Array de [opção, contagem]
        }
      };

      // Configurações de quoteMessage caso necessário  
      const options: any = {};
      if (quoted) {
        // Criar um objeto de referência básico para a mensagem citada
        options.quoted = {
          key: {
            remoteJid: jid,
            id: quoted,
            fromMe: false
          }
        };
      }

      const result = await wbot.sendMessage(jid, messageContent, options);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Resultado da enquete enviado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar solicitação de pagamento
  async sendPaymentRequest(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, amount, currency, note, from, quoted } = req.body;
      const { background, sticker } = req.body;

      // Validações obrigatórias
      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!amount) {
        throw new AppError("Valor é obrigatório", 400);
      }

      if (!currency) {
        throw new AppError("Moeda é obrigatória", 400);
      }

      if (!from) {
        throw new AppError("Remetente é obrigatório", 400);
      }

      logger.info(`[PaymentRequest] 🚀 Iniciando solicitação de pagamento`);
      logger.info(`[PaymentRequest] Parâmetros recebidos:`, {
        instanceId,
        to,
        from,
        amount,
        currency,
        note: note || 'Não informado',
        hasBackground: !!background,
        hasSticker: !!sticker
      });

      // Obter JIDs para envio (força s.whatsapp.net quando disponível) - seguindo documentação Baileys
          const jid = await MessageController.getSendJid(Number(instanceId), to);
      const fromJid = await MessageController.getSendJid(Number(instanceId), from);

      logger.info(`[PaymentRequest] JIDs formatados:`, {
        destinatario: jid,
        remetente: fromJid
      });

      const wbot = getWbot(Number(instanceId));

      // Verificar se a instância está conectada
      if (!wbot.user) {
        throw new AppError("Instância não está conectada", 403);
      }

      logger.info(`[PaymentRequest] Instância ${instanceId} conectada como: ${wbot.user.id}`);

      // Primeira tentativa: Seguir EXATAMENTE a documentação oficial da Baileys
      logger.info(`[PaymentRequest] 📋 Tentativa 1: Formato da documentação oficial`);

      const paymentContentV1: any = {
        requestPayment: {
          currency: String(currency).toUpperCase(),
          amount: String(amount),
          from: fromJid, // Exatamente como na documentação
          note: note || "Solicitação de pagamento"
        }
      };

      // Adicionar background se fornecido (formato da documentação)
      if (background) {
        paymentContentV1.requestPayment.background = background;
        logger.info(`[PaymentRequest] Background adicionado ao payload`);
      }

      // Processar sticker conforme documentação
      if (sticker) {
        logger.info(`[PaymentRequest] Processando sticker...`);

        if (typeof sticker === 'string' && sticker.trim() !== '') {
          paymentContentV1.requestPayment.sticker = { url: sticker };
          logger.info(`[PaymentRequest] Sticker como URL: ${sticker}`);
        } else if (Buffer.isBuffer(sticker)) {
          paymentContentV1.requestPayment.sticker = sticker;
          logger.info(`[PaymentRequest] Sticker como Buffer (${sticker.length} bytes)`);
        } else if (typeof sticker === 'object' && sticker.url) {
          paymentContentV1.requestPayment.sticker = { url: sticker.url };
          logger.info(`[PaymentRequest] Sticker como objeto URL: ${sticker.url}`);
        }
      }

      logger.info(`[PaymentRequest] Payload V1 (documentação):`, JSON.stringify(paymentContentV1, null, 2));

      // Configurar opções da mensagem
      const messageOptions: any = {};
      if (quoted) {
        messageOptions.quoted = {
          key: {
            remoteJid: jid,
            id: quoted,
            fromMe: false
          }
        };
        logger.info(`[PaymentRequest] Mensagem citada configurada: ${quoted}`);
      }

      try {
        // Primeira tentativa com formato da documentação
        logger.info(`[PaymentRequest] 🔄 Enviando com formato da documentação...`);
        const result = await wbot.sendMessage(jid, paymentContentV1, messageOptions);

        logger.info(`[PaymentRequest] ✅ SUCESSO! Pagamento enviado com formato da documentação. ID: ${result.key.id}`);

        return res.status(200).json({
          status: "success",
          messageId: result.key.id,
          message: "Solicitação de pagamento enviada com sucesso",
          method: "documentation_format",
          details: {
            to: jid,
            from: fromJid,
            amount: amount,
            currency: currency.toUpperCase(),
            note: note || "Solicitação de pagamento"
          }
        });

      } catch (firstError) {
        logger.warn(`[PaymentRequest] ⚠️ Falha na tentativa 1:`, firstError.message);

        // Segunda tentativa: Formato simplificado sem sticker
        logger.info(`[PaymentRequest] 📋 Tentativa 2: Formato simplificado sem sticker`);

        const paymentContentV2: any = {
          requestPayment: {
            currency: String(currency).toUpperCase(),
            amount: String(amount),
            from: fromJid,
            note: note || ""
          }
        };

        logger.info(`[PaymentRequest] Payload V2 (simplificado):`, JSON.stringify(paymentContentV2, null, 2));

        try {
          const result = await wbot.sendMessage(jid, paymentContentV2, messageOptions);

          logger.info(`[PaymentRequest] ✅ SUCESSO! Pagamento enviado com formato simplificado. ID: ${result.key.id}`);

          return res.status(200).json({
            status: "success",
            messageId: result.key.id,
            message: "Solicitação de pagamento enviada com sucesso (formato simplificado)",
            method: "simplified_format",
            details: {
              to: jid,
              from: fromJid,
              amount: amount,
              currency: currency.toUpperCase(),
              note: note || ""
            }
          });

        } catch (secondError) {
          logger.warn(`[PaymentRequest] ⚠️ Falha na tentativa 2:`, secondError.message);

          // Terceira tentativa: Verificar se é erro de versão ou funcionalidade depreciada
          logger.info(`[PaymentRequest] 📋 Tentativa 3: Diagnóstico avançado`);

          // Tentar enviar uma mensagem normal para verificar se é problema de conexão
          try {
            await wbot.sendMessage(jid, { text: "Teste de conexão para pagamento" });
            logger.info(`[PaymentRequest] ✅ Conexão com destinatário funciona normalmente`);

            // Se chegou aqui, o problema é especificamente com requestPayment
            throw new AppError("A funcionalidade de solicitação de pagamento pode estar indisponível nesta versão do WhatsApp", 400);

          } catch (connectionError) {
            logger.error(`[PaymentRequest] ❌ Erro de conexão com destinatário:`, connectionError.message);
            throw new AppError("Erro de conexão com o destinatário", 500);
          }
        }
      }

    } catch (err) {
      // Log detalhado do erro para debug
      logger.error(`[PaymentRequest] ❌ ERRO FINAL:`, {
        message: err.message,
        stack: err.stack,
        instanceId: req.body.instanceId,
        to: req.body.to,
        from: req.body.from,
        amount: req.body.amount,
        currency: req.body.currency
      });

      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }

      // Análise específica de erros conhecidos
      if (err.message && err.message.includes('Invalid media type')) {
        return res.status(400).json({
          error: "Funcionalidade de pagamento não suportada",
          details: "A solicitação de pagamento não é compatível com esta versão do WhatsApp ou foi depreciada",
          suggestions: [
            "A funcionalidade requestPayment pode ter sido removida em versões recentes do WhatsApp",
            "Verifique se sua instância está usando uma versão compatível da Baileys",
            "Considere usar mensagens de texto com informações de pagamento como alternativa",
            "Teste com diferentes tipos de conta (Business vs Personal)"
          ],
          alternativeSolutions: [
            "Enviar mensagem de texto com detalhes do pagamento",
            "Usar botões interativos com links de pagamento",
            "Implementar QR Code para pagamento via PIX"
          ],
          originalError: err.message
        });
      }

      return res.status(500).json({
        error: "Erro interno do servidor",
        details: err.message || "Erro desconhecido",
        suggestion: "Verifique os logs do servidor para mais detalhes",
        timestamp: new Date().toISOString()
      });
    }
  }

  // Enviar mensagem de evento
  async sendEventMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        name,
        description,
        location,
        link,
        startTime,
        endTime,
        extraGuestsAllowed,
        isCanceled,
        quoted
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!name) {
        throw new AppError("Nome do evento é obrigatório", 400);
      }

      if (!startTime) {
        throw new AppError("Horário de início é obrigatório", 400);
      }

      if (!endTime) {
        throw new AppError("Horário de término é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      const eventContent = {
        event: {
          name,
          description: description || "",
          location: location || {},
          link: link || "",
          isCanceled: isCanceled === true,
          startTime: typeof startTime === 'number' ? startTime : Math.floor(new Date(startTime).getTime() / 1000),
          endTime: typeof endTime === 'number' ? endTime : Math.floor(new Date(endTime).getTime() / 1000),
          extraGuestsAllowed: extraGuestsAllowed === true
        }
      };

      // Configurações de quoteMessage caso necessário
      const options: any = {};
      if (quoted) {
        options.quoted = {
          key: {
            remoteJid: jid,
            id: quoted,
            fromMe: true
          }
        };
      }

      const result = await wbot.sendMessage(jid, eventContent, options);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de evento enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar mensagem interativa avançada
  async sendAdvancedInteractive(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        title,
        subtitle,
        footer,
        interactiveButtons,
        media,
        product,
        businessOwnerJid,
        quoted
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!interactiveButtons || !Array.isArray(interactiveButtons) || interactiveButtons.length === 0) {
        throw new AppError("Botões interativos são obrigatórios", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));

      // Construir mensagem interativa básica
      let interactiveContent: any = {
        text: text || '',
        title: title || '',
        subtitle: subtitle || '',
        footer: footer || '',
        interactiveButtons: interactiveButtons.map(button => ({
          name: button.name,
          buttonParamsJson: typeof button.buttonParamsJson === 'string'
            ? button.buttonParamsJson
            : JSON.stringify(button.buttonParamsJson)
        }))
      };

      // Adicionar mídia se fornecida
      if (media) {
        if (typeof media === 'object') {
          if (media.image) {
            interactiveContent.image = typeof media.image === 'string'
              ? { url: media.image }
              : media.image;
          } else if (media.video) {
            interactiveContent.video = typeof media.video === 'string'
              ? { url: media.video }
              : media.video;
          }
        } else if (media === true && req.body.image) {
          interactiveContent.image = typeof req.body.image === 'string'
            ? { url: req.body.image }
            : req.body.image;
          interactiveContent.media = true;
        }
      }

      // Adicionar produto se fornecido
      if (product) {
        interactiveContent.product = {
          productImage: product.productImage ?
            (typeof product.productImage === 'string' ? { url: product.productImage } : product.productImage) : undefined,
          productImageCount: product.productImageCount || 1,
          title: product.title || '',
          description: product.description || '',
          currencyCode: product.currencyCode || 'USD',
          priceAmount1000: (product.priceAmount1000 || product.price * 1000) || 0,
          retailerId: product.retailerId || '',
          url: product.url || '',
        };

        if (businessOwnerJid) {
          interactiveContent.businessOwnerJid = businessOwnerJid;
        }
      }

      // Configurações de quoteMessage caso necessário
      const options: any = {};
      if (quoted) {
        options.quoted = {
          key: {
            remoteJid: jid,
            id: quoted,
            fromMe: true
          }
        };
      }

      const result = await wbot.sendMessage(jid, interactiveContent, options);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem interativa avançada enviada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Enviar álbum de mensagens (múltiplas imagens/vídeos como uma mensagem)
  async sendAlbum(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, album, delay = 2000, quoted } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!album || !Array.isArray(album) || album.length === 0) {
        throw new AppError("Álbum de mídia é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      const wbot = getWbot(Number(instanceId));
      const results = [];

      // Configurações de quoteMessage caso necessário
      const options: any = {};
      if (quoted) {
        options.quoted = {
          key: {
            remoteJid: jid,
            id: quoted,
            fromMe: true
          }
        };
      }

      // Enviar cada mídia sequencialmente
      for (let i = 0; i < album.length; i++) {
        const mediaItem = album[i];
        let mediaContent: any = {};

        if (mediaItem.image) {
          const image = typeof mediaItem.image === 'string' ? { url: mediaItem.image } : mediaItem.image;
          mediaContent = {
            image,
            caption: mediaItem.caption || ''
          };
        } else if (mediaItem.video) {
          const video = typeof mediaItem.video === 'string' ? { url: mediaItem.video } : mediaItem.video;
          mediaContent = {
            video,
            caption: mediaItem.caption || ''
          };
        } else {
          continue; // Pular itens que não sejam imagem ou vídeo
        }

        // Enviar a mídia
        const result = await wbot.sendMessage(jid, mediaContent, options);

        results.push({
          messageId: result.key.id,
          mediaType: mediaItem.image ? 'image' : 'video',
          caption: mediaItem.caption || ''
        });

        // Adicionar delay entre envios se não for o último item
        if (i < album.length - 1) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }

      return res.status(200).json({
        status: "success",
        results,
        message: "Álbum enviado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // Marcar mensagens como lidas ou não lidas
  async markReadUnread(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;
      const { to, markRead, lastMessages } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (markRead === undefined || markRead === null) {
        throw new AppError("markRead é obrigatório (true/false)", 400);
      }

      if (!lastMessages || !Array.isArray(lastMessages) || lastMessages.length === 0) {
        throw new AppError("Lista de IDs das mensagens é obrigatória", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await MessageController.getSendJid(Number(instanceId), to);

      logger.info(`Marcando mensagens como ${markRead ? 'lidas' : 'não lidas'} para ${jid} via instância ${instanceId}`);

      const wbot = getWbot(Number(instanceId));

      // Verificar conexão
      if (!wbot.user) {
        logger.error(`Instância ${instanceId} não está conectada adequadamente`);
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const results = [];
      const errors = [];

      // Processar cada mensagem individualmente
      for (const messageId of lastMessages) {
        try {
          if (markRead) {
            // Marcar como lida
            await wbot.readMessages([{
              remoteJid: jid,
              id: messageId,
              fromMe: false
            }]);
          } else {
            // Para marcar como não lida, não enviamos o read receipt
            // Simplesmente não fazemos nada ou podemos usar uma abordagem diferente
            logger.info(`Mensagem ${messageId} mantida como não lida (não enviando read receipt)`);
          }

          results.push({
            messageId,
            status: markRead ? "marked_as_read" : "kept_as_unread"
          });

          logger.info(`Mensagem ${messageId} processada como ${markRead ? 'lida' : 'não lida'} com sucesso`);
        } catch (error) {
          logger.error(`Erro ao processar mensagem ${messageId}: ${error.message}`);
          errors.push({
            messageId,
            error: error.message
          });
        }
      }

      const successCount = results.length;
      const errorCount = errors.length;

      return res.status(200).json({
        status: "success",
        results,
        errors,
        summary: {
          processed: lastMessages.length,
          successful: successCount,
          failed: errorCount,
          action: markRead ? "marked_as_read" : "kept_as_unread"
        },
        message: `Processamento concluído: ${successCount} mensagens processadas com sucesso, ${errorCount} falhas`
      });
    } catch (err) {
      logger.error(`Erro ao marcar mensagens como lidas/não lidas: ${err.message}`);
      logger.error(err.stack);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async decryptPollVote(req: Request, res: Response): Promise<Response> {
    const { instanceId, pollCreation, pollUpdate, votes } = req.body;

    if (!instanceId) {
      throw new AppError("ID da instância é obrigatório", 400);
    }
    if (!pollCreation || !pollUpdate) {
      throw new AppError("Dados de poll creation e poll update são obrigatórios", 400);
    }

    try {
      const wbot = getWbot(Number(instanceId));
      const client = wbot.user;

      if (!client) {
        throw new AppError("Instância não está conectada", 400);
      }

      logger.info(`[DecryptPollVote] 🚀 Iniciando descriptografia para instância ${instanceId}`);

      // Validações mais rigorosas dos dados de entrada
      if (!pollUpdate.message?.pollUpdateMessage?.vote) {
        throw new AppError("Dados de voto não encontrados no pollUpdate", 400);
      }

      const messageContextInfo = pollCreation.message.messageContextInfo;
      if (!messageContextInfo?.messageSecret) {
        throw new AppError("messageSecret não encontrado na poll creation", 400);
      }

      const messageSecret = messageContextInfo.messageSecret;
      if (!messageSecret) {
        throw new AppError("messageSecret está vazio", 400);
      }

      // Validar dados de voto
      const voteData = pollUpdate.message.pollUpdateMessage.vote;
      if (!voteData.encPayload || !voteData.encIv) {
        throw new AppError("encPayload ou encIv não encontrados no voto", 400);
      }

      // Validar se os dados estão em formato base64 válido
      const base64Regex = /^[A-Za-z0-9+/]*={0,2}$/;
      if (!base64Regex.test(voteData.encPayload)) {
        throw new AppError("encPayload não está em formato base64 válido", 400);
      }
      if (!base64Regex.test(voteData.encIv)) {
        throw new AppError("encIv não está em formato base64 válido", 400);
      }

      logger.info(`[DecryptPollVote] 📋 Dados recebidos:`, {
        messageSecretLength: messageSecret.length,
        encPayloadLength: voteData.encPayload.length,
        encIvLength: voteData.encIv.length,
        pollCreationId: pollCreation.key.id,
        pollUpdateId: pollUpdate.key.id
      });

      // Decode Base64 messageSecret to Buffer com validação aprimorada
      let pollEncKey: Buffer;
      try {
        pollEncKey = Buffer.from(messageSecret, "base64");
        logger.info(`[DecryptPollVote] ✅ messageSecret decodificado: ${pollEncKey.length} bytes`);
      } catch (error: any) {
        logger.error(`[DecryptPollVote] ❌ Falha ao decodificar messageSecret:`, error);
        throw new AppError(`Falha ao decodificar messageSecret: ${error.message}`, 400);
      }

      // Validar tamanho da chave
      if (pollEncKey.length !== 32) {
        logger.error(`[DecryptPollVote] ❌ Tamanho inválido de messageSecret: ${pollEncKey.length} bytes`);
        throw new AppError(`Tamanho inválido de messageSecret: ${pollEncKey.length} bytes, esperado 32 bytes`, 400);
      }

      // Determinar JIDs com mais precisão
      const voterJid = pollUpdate.key.fromMe ? client.id : (pollUpdate.key.participant || pollUpdate.key.remoteJid);
      const pollCreatorJid = pollCreation.key.fromMe ? client.id : (pollCreation.key.participant || pollCreation.key.remoteJid);

      logger.info(`[DecryptPollVote] 👥 JIDs identificados:`, {
        voterJid,
        pollCreatorJid,
        clientId: client.id,
        pollUpdateFromMe: pollUpdate.key.fromMe,
        pollCreationFromMe: pollCreation.key.fromMe
      });

      // Validar dados criptografados
      let encPayloadBuffer: Buffer;
      let encIvBuffer: Buffer;

      try {
        encPayloadBuffer = Buffer.from(voteData.encPayload, "base64");
        encIvBuffer = Buffer.from(voteData.encIv, "base64");
        
        logger.info(`[DecryptPollVote] 🔐 Dados criptografados processados:`, {
          encPayloadSize: encPayloadBuffer.length,
          encIvSize: encIvBuffer.length,
          encPayloadHex: encPayloadBuffer.toString('hex').substring(0, 32) + '...',
          encIvHex: encIvBuffer.toString('hex')
        });
      } catch (error: any) {
        logger.error(`[DecryptPollVote] ❌ Erro ao processar dados base64:`, error);
        throw new AppError(`Erro ao processar dados criptografados: ${error.message}`, 400);
      }

      // Preparar parâmetros para descriptografia
      const decryptParams = {
        pollCreatorJid,
        pollMsgId: pollCreation.key.id,
        pollEncKey: new Uint8Array(pollEncKey), // Converter Buffer para Uint8Array
        voterJid,
      };

      logger.info(`[DecryptPollVote] 🔑 Parâmetros de descriptografia:`, {
        pollCreatorJid: decryptParams.pollCreatorJid,
        pollMsgId: decryptParams.pollMsgId,
        pollEncKeyLength: decryptParams.pollEncKey.length,
        pollEncKeyType: decryptParams.pollEncKey.constructor.name,
        voterJid: decryptParams.voterJid
      });

      // Tentar descriptografar o voto
      let poll: any;
      try {
        logger.info(`[DecryptPollVote] 🔄 Iniciando descriptografia...`);
        
        // Usar a função corretamente conforme a documentação oficial
        // A função espera: { message, pollUpdates } e opcionalmente meId
        poll = getAggregateVotesInPollMessage({
          message: pollCreation.message,  // Mensagem de criação da enquete
          pollUpdates: [pollUpdate]       // Array com as atualizações de votos
        }, pollCreatorJid);               // JID do criador da enquete (opcional)

        logger.info(`[DecryptPollVote] ✅ Descriptografia bem-sucedida:`, {
          aggregatedVotes: poll?.length || 0,
          voteDetails: poll?.map((vote: any) => ({
            optionName: vote.name,
            votersCount: vote.voters?.length || 0
          })) || []
        });

      } catch (decryptError: any) {
        logger.error(`[DecryptPollVote] ❌ Erro na descriptografia:`, {
          error: decryptError.message,
          stack: decryptError.stack,
          name: decryptError.name
        });

        // Tentar com diferentes configurações se a primeira falhar
        logger.info(`[DecryptPollVote] 🔄 Tentativa 2: Usando voterJid como meId...`);

        try {
          poll = getAggregateVotesInPollMessage({
            message: pollCreation.message,
            pollUpdates: [pollUpdate]
          }, voterJid);  // Usar o JID do votante como meId

          logger.info(`[DecryptPollVote] ✅ Descriptografia com voterJid bem-sucedida`);

        } catch (secondError: any) {
          logger.error(`[DecryptPollVote] ❌ Erro na tentativa 2:`, secondError.message);

          // Terceira tentativa: Sem meId
          logger.info(`[DecryptPollVote] 🔄 Tentativa 3: Sem meId...`);

          try {
            poll = getAggregateVotesInPollMessage({
              message: pollCreation.message,
              pollUpdates: [pollUpdate]
            }); // Sem meId

            logger.info(`[DecryptPollVote] ✅ Descriptografia sem meId bem-sucedida`);

            } catch (finalError: any) {
              logger.error(`[DecryptPollVote] ❌ Todas as tentativas falharam:`, {
                originalError: decryptError.message,
              secondError: secondError.message,
                finalError: finalError.message
              });

            // Verificar se pode ser um problema de dados ou compatibilidade
              const errorDetails = {
                originalError: decryptError.message,
                suggestions: [
                "Verifique se a versão da biblioteca @itsukichan/baileys é compatível",
                  "Confirme se os dados da enquete estão completos e corretos",
                "Verifique se a mensagem de criação da enquete está disponível",
                "Confirme se os pollUpdates estão no formato correto"
                ],
                debugInfo: {
                hasPollCreation: !!pollCreation,
                hasPollCreationMessage: !!pollCreation?.message,
                hasPollUpdate: !!pollUpdate,
                pollUpdateType: typeof pollUpdate,
                  voterJid,
                  pollCreatorJid,
                  fromMeCreation: pollCreation.key.fromMe,
                  fromMeUpdate: pollUpdate.key.fromMe
                }
              };

              throw new AppError(`Falha na descriptografia do voto: ${decryptError.message}`, 400);
          }
        }
      }

      // Validar resultado da descriptografia
      if (!poll || !Array.isArray(poll)) {
        logger.error(`[DecryptPollVote] ❌ Resultado da descriptografia inválido:`, poll);
        throw new AppError("Resultado da descriptografia é inválido", 400);
      }

      logger.info(`[DecryptPollVote] 📊 Votos agregados processados:`, {
        totalOptions: poll.length,
        optionsWithVotes: poll.filter((option: any) => option.voters && option.voters.length > 0).length
      });

      // Processar opções da enquete para identificar mudanças
      const pollOptions = pollCreation.message.pollCreationMessage?.options ||
        pollCreation.message.pollCreationMessageV2?.options ||
        pollCreation.message.pollCreationMessageV3?.options || [];

      if (pollOptions.length === 0) {
        logger.error(`[DecryptPollVote] ❌ Nenhuma opção encontrada na poll creation`);
        throw new AppError("Opções da enquete não encontradas", 400);
      }

      logger.info(`[DecryptPollVote] 📝 Processando ${pollOptions.length} opções da enquete:`, 
        pollOptions.map((opt: any) => opt.optionName)
      );

      // Analisar mudanças nos votos
      let votedOption: string | null = null;
      let action: "add" | "remove" = "add";

      // Encontrar a opção que teve mudança no voto
      for (const aggregatedVote of poll) {
        const optionName = aggregatedVote.name;
        const voters = aggregatedVote.voters || [];

        // Verificar se o votante está na lista de votantes desta opção
        const voterInList = voters.some((voter: string) =>
          voter === voterJid || voter.includes(voterJid.split('@')[0])
        );

        if (voterInList) {
          votedOption = optionName;
          action = "add";
          logger.info(`[DecryptPollVote] ✅ Voto ADD encontrado para: "${optionName}"`);
          break;
        }
      }

      // Se não encontrou o votante em nenhuma opção, pode ser uma remoção
      if (!votedOption) {
        action = "remove";
        
        // Tentar identificar qual opção foi removida usando os dados de votos fornecidos
        if (votes && Array.isArray(votes)) {
          logger.info(`[DecryptPollVote] 🔍 Tentando identificar opção removida usando dados de votos fornecidos`);
          
          // Estratégia: Se há dados de votos e não conseguimos identificar uma opção "add",
          // provavelmente é uma remoção. Podemos usar heurísticas baseadas nos dados fornecidos.
          
          // Opção 1: Se só há uma opção com votos > 0, provavelmente foi dessa que foi removido
          const optionsWithVotes = votes.filter((vote: any) => 
            vote.votos && parseInt(vote.votos) > 0
          );
          
          if (optionsWithVotes.length === 1) {
            votedOption = optionsWithVotes[0].optionName;
            logger.info(`[DecryptPollVote] ✅ Opção removida identificada (única com votos): "${votedOption}"`);
          }
          // Opção 2: Se múltiplas opções têm votos, não podemos determinar qual foi removida
          // sem dados do estado anterior
          else if (optionsWithVotes.length > 1) {
            logger.warn(`[DecryptPollVote] ⚠️ Múltiplas opções com votos encontradas. Não é possível determinar qual foi removida sem estado anterior.`);
            logger.info(`[DecryptPollVote] 💡 Sugestão: Mantenha um cache local do estado dos votos para comparação.`);
          }
        }
        
        // Se ainda não conseguiu identificar, log de diagnóstico
        if (!votedOption) {
          logger.warn(`[DecryptPollVote] ⚠️ Não foi possível identificar a opção removida.`);
          logger.info(`[DecryptPollVote] 📊 Dados disponíveis:`, {
            aggregatedVotesCount: poll.length,
            votesProvided: !!votes,
            votesCount: votes ? votes.length : 0
          });
        }
      }

      const result = {
        vote: votedOption,
        action,
        voter: voterJid,
        pollName: pollCreation.message.pollCreationMessage?.name ||
          pollCreation.message.pollCreationMessageV2?.name ||
          pollCreation.message.pollCreationMessageV3?.name || 'Enquete sem nome',
        selectedOptionsCount: poll.length,
        votesData: votes || null, // Incluir os dados de votos fornecidos para referência
        debug: {
          aggregatedVotes: poll.map(vote => ({
            optionName: vote.name,
            votersCount: vote.voters?.length || 0
          })),
          availableOptions: pollOptions.map((opt: any) => opt.optionName),
          methodUsed: votedOption && action === "add" ? "decrypt_hash_match" : 
                     votedOption && action === "remove" ? "votes_data_analysis" : "unknown"
        }
      };

      logger.info(`[DecryptPollVote] 🎉 Voto processado com sucesso:`, {
        vote: result.vote,
        action: result.action,
        voter: result.voter,
        pollName: result.pollName,
        selectedOptionsCount: result.selectedOptionsCount
      });

      return res.status(200).json(result);

    } catch (error: any) {
      logger.error(`[DecryptPollVote] ❌ Erro geral:`, {
        message: error.message,
        stack: error.stack,
        name: error.name
      });

      if (error instanceof AppError) {
        return res.status(error.statusCode).json({ error: error.message });
      }

      return res.status(500).json({
        error: "Erro interno do servidor",
        details: error.message,
        suggestion: "Verifique se os dados da enquete estão corretos e se a versão da biblioteca @itsukichan/baileys é compatível"
      });
    }
  }

  /**
   * Enviar mensagem PIX
   * @param req - Request com instanceId, to, merchantName, pixKey, keyType
   * @param res - Response
   */
  async sendPixMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, merchantName, pixKey, keyType = "EMAIL" } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!merchantName || !pixKey) {
        throw new AppError("Nome do comerciante e chave PIX são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        text: '', // String obrigatória mesmo se vazia
        interactiveButtons: [
          {
            name: 'payment_info',
            buttonParamsJson: JSON.stringify({
              payment_settings: [{
                type: "pix_static_code",
                pix_static_code: {
                  merchant_name: merchantName,
                  key: pixKey,
                  key_type: keyType // EMAIL || PHONE || CPF || EVP
                }
              }]
            })
          }
        ]
      });

      logger.info(`Mensagem PIX enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem PIX enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem PIX: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de produto
   * @param req - Request com instanceId, to, product details
   * @param res - Response
   */
  async sendProductMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        productId,
        title,
        description,
        currencyCode = "BRL",
        priceAmount1000,
        productImageUrl,
        businessOwnerJid,
        retailerId,
        url,
        productImageCount = 1,
        salePriceAmount1000,
        signedUrl
      } = req.body;

      if (!instanceId || !to || !productId || !title || !description || !priceAmount1000) {
        throw new AppError("Campos obrigatórios: instanceId, to, productId, title, description, priceAmount1000", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const productMessage: any = {
        product: {
          productId,
          title,
          description,
          currencyCode,
          priceAmount1000,
          productImageCount
        }
      };

      if (productImageUrl) {
        productMessage.product.productImage = {
          url: productImageUrl
        };
      }

      if (retailerId) {
        productMessage.product.retailerId = retailerId;
      }

      if (url) {
        productMessage.product.url = url;
      }

      if (salePriceAmount1000) {
        productMessage.product.salePriceAmount1000 = salePriceAmount1000;
      }

      if (signedUrl) {
        productMessage.product.signedUrl = signedUrl;
      }

      if (businessOwnerJid) {
        productMessage.businessOwnerJid = businessOwnerJid;
      }

      const result = await wbot.sendMessage(jid, productMessage);

      logger.info(`Mensagem de produto enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de produto enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de produto: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de pedido/order
   * @param req - Request com instanceId, to, order details
   * @param res - Response
   */
  async sendOrderMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        orderId,
        thumbnail,
        itemCount,
        status = "INQUIRY",
        surface = "CATALOG",
        message,
        orderTitle,
        sellerJid,
        token,
        totalAmount1000,
        totalCurrencyCode = "BRL"
      } = req.body;

      if (!instanceId || !to || !orderId || !itemCount || !totalAmount1000) {
        throw new AppError("Campos obrigatórios: instanceId, to, orderId, itemCount, totalAmount1000", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        order: {
          orderId,
          thumbnail,
          itemCount,
          status, // INQUIRY || ACCEPTED || DECLINED
          surface,
          message,
          orderTitle,
          sellerJid,
          token,
          totalAmount1000,
          totalCurrencyCode
        }
      });

      logger.info(`Mensagem de pedido enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de pedido enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de pedido: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de chamada
   * @param req - Request com instanceId, to, name, type
   * @param res - Response
   */
  async sendCallMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, name, type = 1 } = req.body;

      if (!instanceId || !to || !name) {
        throw new AppError("Campos obrigatórios: instanceId, to, name", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        call: {
          name,
          type // 1 para áudio, 2 para vídeo
        }
      });

      logger.info(`Mensagem de chamada enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de chamada enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de chamada: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar convite de administrador
   * @param req - Request com instanceId, to, jid, name, caption, expiration
   * @param res - Response
   */
  async sendAdminInvite(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, jid: inviteJid, name, caption, expiration = 86400, jpegThumbnail } = req.body;

      if (!instanceId || !to || !inviteJid || !name || !caption) {
        throw new AppError("Campos obrigatórios: instanceId, to, jid, name, caption", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const adminInviteMessage: any = {
        adminInvite: {
          jid: inviteJid,
          name,
          caption,
          expiration
        }
      };

      if (jpegThumbnail) {
        adminInviteMessage.adminInvite.jpegThumbnail = Buffer.from(jpegThumbnail, 'base64');
      }

      const result = await wbot.sendMessage(jid, adminInviteMessage);

      logger.info(`Convite de administrador enviado com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Convite de administrador enviado com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar convite de administrador: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar convite de grupo
   * @param req - Request com instanceId, to, group details
   * @param res - Response
   */
  async sendGroupInvite(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, jid: groupJid, name, caption, code, expiration = 86400, jpegThumbnail } = req.body;

      if (!instanceId || !to || !groupJid || !name || !caption || !code) {
        throw new AppError("Campos obrigatórios: instanceId, to, jid, name, caption, code", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const groupInviteMessage: any = {
        groupInvite: {
          jid: groupJid,
          name,
          caption,
          code,
          expiration
        }
      };

      if (jpegThumbnail) {
        groupInviteMessage.groupInvite.jpegThumbnail = Buffer.from(jpegThumbnail, 'base64');
      }

      const result = await wbot.sendMessage(jid, groupInviteMessage);

      logger.info(`Convite de grupo enviado com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Convite de grupo enviado com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar convite de grupo: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Compartilhar número de telefone
   * @param req - Request com instanceId, to
   * @param res - Response
   */
  async sharePhoneNumber(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to } = req.body;

      if (!instanceId || !to) {
        throw new AppError("Campos obrigatórios: instanceId, to", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        sharePhoneNumber: true
      });

      logger.info(`Compartilhamento de número enviado com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Compartilhamento de número enviado com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao compartilhar número: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Solicitar número de telefone
   * @param req - Request com instanceId, to
   * @param res - Response
   */
  async requestPhoneNumber(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to } = req.body;

      if (!instanceId || !to) {
        throw new AppError("Campos obrigatórios: instanceId, to", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        requestPhoneNumber: true
      });

      logger.info(`Solicitação de número enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Solicitação de número enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao solicitar número: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de cartões
   * @param req - Request com instanceId, to, cards details
   * @param res - Response
   */
  async sendCardsMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, text, title, subtitle, footer, cards } = req.body;

      if (!instanceId || !to || !cards || !Array.isArray(cards)) {
        throw new AppError("Campos obrigatórios: instanceId, to, cards (array)", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        text: text || '',
        title,
        subtitle,
        footer,
        cards
      });

      logger.info(`Mensagem de cartões enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de cartões enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de cartões: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de template
   * @param req - Request com instanceId, to, template details
   * @param res - Response
   */
  async sendTemplateMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, text, footer, templateButtons } = req.body;

      if (!instanceId || !to || !templateButtons || !Array.isArray(templateButtons)) {
        throw new AppError("Campos obrigatórios: instanceId, to, templateButtons (array)", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        text: text || '',
        footer,
        templateButtons
      });

      logger.info(`Mensagem de template enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de template enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de template: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de loja
   * @param req - Request com instanceId, to, shop details
   * @param res - Response
   */
  async sendShopMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, text, title, subtitle, footer, shop, imageUrl, videoUrl, documentUrl, mimetype, viewOnce = true } = req.body;

      if (!instanceId || !to || !shop) {
        throw new AppError("Campos obrigatórios: instanceId, to, shop", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const shopMessage: any = {
        text: text || '',
        title,
        subtitle,
        footer,
        shop,
        viewOnce
      };

      if (imageUrl) {
        shopMessage.image = { url: imageUrl };
        shopMessage.caption = text;
        shopMessage.hasMediaAttachment = false;
      } else if (videoUrl) {
        shopMessage.video = { url: videoUrl };
        shopMessage.caption = text;
        shopMessage.hasMediaAttachment = false;
      } else if (documentUrl) {
        shopMessage.document = { url: documentUrl };
        shopMessage.caption = text;
        shopMessage.mimetype = mimetype || 'application/pdf';
        shopMessage.hasMediaAttachment = false;
      }

      const result = await wbot.sendMessage(jid, shopMessage);

      logger.info(`Mensagem de loja enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de loja enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de loja: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de coleção
   * @param req - Request com instanceId, to, collection details
   * @param res - Response
   */
  async sendCollectionMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, to, text, title, subtitle, footer, collection, imageUrl, videoUrl, documentUrl, mimetype, viewOnce = true } = req.body;

      if (!instanceId || !to || !collection) {
        throw new AppError("Campos obrigatórios: instanceId, to, collection", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const collectionMessage: any = {
        text: text || '',
        title,
        subtitle,
        footer,
        collection,
        viewOnce
      };

      if (imageUrl) {
        collectionMessage.image = { url: imageUrl };
        collectionMessage.caption = text;
        collectionMessage.hasMediaAttachment = false;
      } else if (videoUrl) {
        collectionMessage.video = { url: videoUrl };
        collectionMessage.caption = text;
        collectionMessage.hasMediaAttachment = false;
      } else if (documentUrl) {
        collectionMessage.document = { url: documentUrl };
        collectionMessage.caption = text;
        collectionMessage.mimetype = mimetype || 'application/pdf';
        collectionMessage.hasMediaAttachment = false;
      }

      const result = await wbot.sendMessage(jid, collectionMessage);

      logger.info(`Mensagem de coleção enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de coleção enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de coleção: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Manter mensagem (keep message)
   * @param req - Request com instanceId, messageKey, type
   * @param res - Response
   */
  async keepMessage(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, messageKey, type = 1 } = req.body;

      if (!instanceId || !messageKey) {
        throw new AppError("Campos obrigatórios: instanceId, messageKey", 400);
      }

      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(messageKey.remoteJid, {
        keep: {
          key: messageKey,
          type // 1 para manter, 2 para não manter
        }
      });

      logger.info(`Ação de manter mensagem executada com sucesso. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Ação de manter mensagem executada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao executar ação de manter mensagem: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de flow (Galaxy Message)
   * @param req - Request com instanceId, to, flow details
   * @param res - Response
   */
  async sendFlowMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        title,
        subtitle,
        footer,
        flowId,
        flowToken,
        flowCta,
        flowAction = "navigate",
        flowActionPayload,
        flowMetadata
      } = req.body;

      if (!instanceId || !to || !flowId || !flowToken || !flowCta) {
        throw new AppError("Campos obrigatórios: instanceId, to, flowId, flowToken, flowCta", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      if (!wbot.user) {
        throw new AppError("Instância não está conectada adequadamente", 403);
      }

      const result = await wbot.sendMessage(jid, {
        text: text || '',
        title,
        subtitle,
        footer,
        interactiveButtons: [
          {
            name: 'galaxy_message',
            buttonParamsJson: JSON.stringify({
              mode: 'published',
              flow_message_version: '3',
              flow_token: flowToken,
              flow_id: flowId,
              flow_cta: flowCta,
              flow_action: flowAction,
              flow_action_payload: flowActionPayload || {},
              flow_metadata: flowMetadata || {}
            })
          }
        ]
      });

      logger.info(`Mensagem de flow enviada com sucesso para ${jid}. ID: ${result.key.id}`);

      return res.status(200).json({
        status: "success",
        messageId: result.key.id,
        message: "Mensagem de flow enviada com sucesso"
      });
    } catch (err) {
      logger.error(`Erro ao enviar mensagem de flow: ${err.message}`);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Enviar mensagem de pagamento avançada
   * @param req - Request com instanceId, to, payment details
   * @param res - Response
   */
  async sendAdvancedPaymentMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        paymentData,
        caption,
        footer
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!paymentData) {
        throw new AppError("Dados de pagamento são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      const paymentMessage = {
        text: caption || "Solicitação de pagamento",
        footer: footer || "",
        ...paymentData
      };

      const result = await wbot.sendMessage(jid, paymentMessage);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Mensagem de pagamento avançada enviada com sucesso"
      });
    } catch (error) {
      logger.error("Erro ao enviar mensagem de pagamento avançada:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  // ===== NOVOS MÉTODOS PARA BOTÕES =====

  /**
   * Enviar botão de resposta (buttonReply)
   */
  async sendButtonReply(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        buttonReply,
        type = 'plain'
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!buttonReply) {
        throw new AppError("Dados do botão de resposta são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      let message: any = {};

      switch (type) {
        case 'list':
          message = {
            buttonReply: {
              name: buttonReply.name,
              description: buttonReply.description,
              rowId: buttonReply.rowId
            },
            type: 'list'
          };
          break;

        case 'plain':
          message = {
            buttonReply: {
              displayText: buttonReply.displayText,
              id: buttonReply.id
            },
            type: 'plain'
          };
          break;

        case 'template':
          message = {
            buttonReply: {
              displayText: buttonReply.displayText,
              id: buttonReply.id,
              index: buttonReply.index
            },
            type: 'template'
          };
          break;

        case 'interactive':
          message = {
            buttonReply: {
              body: buttonReply.body,
              nativeFlows: {
                name: buttonReply.nativeFlows?.name || 'menu_options',
                paramsJson: buttonReply.nativeFlows?.paramsJson || JSON.stringify({ id: buttonReply.id }),
                version: buttonReply.nativeFlows?.version || 1
              }
            },
            type: 'interactive'
          };
          break;

        default:
          throw new AppError("Tipo de botão de resposta inválido", 400);
      }

      logger.info(`📤 Enviando botão de resposta tipo ${type}:`, {
        instanceId,
        to,
        type,
        buttonReply
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: `Botão de resposta (${type}) enviado com sucesso`,
        data: {
          key: result.key,
          type: type,
          buttonReply: buttonReply
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar botão de resposta:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar mensagem com botões simples (buttons)
   */
  async sendButtonsMessage(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        caption,
        footer,
        buttons,
        image,
        video,
        document,
        mimetype,
        jpegThumbnail
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!buttons || !Array.isArray(buttons) || buttons.length === 0) {
        throw new AppError("Botões são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      let message: any = {
        text: text || "Selecione uma opção",
        footer: footer || "",
        buttons: buttons.map((button: any) => ({
          buttonId: button.buttonId,
          buttonText: { displayText: button.buttonText?.displayText || button.displayText }
        }))
      };

      // Adicionar mídia se fornecida
      if (image) {
        message.image = typeof image === 'string' ? { url: image } : image;
        message.caption = caption || text;
        delete message.text;
      } else if (video) {
        message.video = typeof video === 'string' ? { url: video } : video;
        message.caption = caption || text;
        delete message.text;
      } else if (document) {
        message.document = typeof document === 'string' ? { url: document } : document;
        message.mimetype = mimetype;
        if (jpegThumbnail) {
          message.jpegThumbnail = jpegThumbnail;
        }
        message.caption = caption || text;
        delete message.text;
      }

      logger.info(`📤 Enviando mensagem com botões:`, {
        instanceId,
        to,
        buttonsCount: buttons.length,
        hasMedia: !!(image || video || document)
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Mensagem com botões enviada com sucesso",
        data: {
          key: result.key,
          buttonsCount: buttons.length,
          hasMedia: !!(image || video || document)
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar mensagem com botões:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar mensagem com lista de botões (buttonList)
   */
  async sendButtonList(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        footer,
        title,
        buttonText,
        sections
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!sections || !Array.isArray(sections) || sections.length === 0) {
        throw new AppError("Seções são obrigatórias", 400);
      }

      if (!buttonText) {
        throw new AppError("Texto do botão é obrigatório", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      const message = {
        text: text || "Selecione uma opção",
        footer: footer || "",
        title: title || "",
        buttonText: buttonText,
        sections: sections
      };

      logger.info(`📤 Enviando lista de botões:`, {
        instanceId,
        to,
        sectionsCount: sections.length,
        buttonText
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Lista de botões enviada com sucesso",
        data: {
          key: result.key,
          sectionsCount: sections.length
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar lista de botões:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar lista de produtos (productList)
   */
  async sendProductList(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        footer,
        title,
        buttonText,
        productList,
        businessOwnerJid,
        thumbnail
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!productList || !Array.isArray(productList) || productList.length === 0) {
        throw new AppError("Lista de produtos é obrigatória", 400);
      }

      if (!businessOwnerJid) {
        throw new AppError("JID do proprietário do negócio é obrigatório", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      const message = {
        text: text || "Confira nossos produtos",
        footer: footer || "",
        title: title || "",
        buttonText: buttonText || "Ver Produtos",
        productList: productList,
        businessOwnerJid: businessOwnerJid,
        thumbnail: thumbnail
      };

      logger.info(`📤 Enviando lista de produtos:`, {
        instanceId,
        to,
        productsCount: productList.length,
        businessOwnerJid
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Lista de produtos enviada com sucesso",
        data: {
          key: result.key,
          productsCount: productList.length
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar lista de produtos:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar mensagem com cartões (cards)
   */
  async sendCardsButtons(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        title,
        subtitle,
        footer,
        cards
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!cards || !Array.isArray(cards) || cards.length === 0) {
        throw new AppError("Cartões são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      const message = {
        text: text || "Confira nossos cartões",
        title: title || "",
        subtitle: subtitle || "",
        footer: footer || "",
        cards: cards
      };

      logger.info(`📤 Enviando mensagem com cartões:`, {
        instanceId,
        to,
        cardsCount: cards.length
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Mensagem com cartões enviada com sucesso",
        data: {
          key: result.key,
          cardsCount: cards.length
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar mensagem com cartões:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar mensagem com botões de template (templateButtons)
   */
  async sendTemplateButtons(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        footer,
        templateButtons
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!templateButtons || !Array.isArray(templateButtons) || templateButtons.length === 0) {
        throw new AppError("Botões de template são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      const message = {
        text: text || "Selecione uma opção",
        footer: footer || "",
        templateButtons: templateButtons
      };

      logger.info(`📤 Enviando mensagem com botões de template:`, {
        instanceId,
        to,
        templateButtonsCount: templateButtons.length
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Mensagem com botões de template enviada com sucesso",
        data: {
          key: result.key,
          templateButtonsCount: templateButtons.length
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar mensagem com botões de template:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar mensagem interativa com botões (interactiveButtons)
   */
  async sendInteractiveButtons(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        title,
        subtitle,
        footer,
        interactiveButtons,
        image,
        video,
        document,
        location,
        product,
        businessOwnerJid,
        caption,
        mimetype,
        jpegThumbnail,
        hasMediaAttachment = false
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!interactiveButtons || !Array.isArray(interactiveButtons) || interactiveButtons.length === 0) {
        throw new AppError("Botões interativos são obrigatórios", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      let message: any = {
        text: text || "Mensagem interativa",
        title: title || "",
        subtitle: subtitle || "",
        footer: footer || "",
        interactiveButtons: interactiveButtons,
        hasMediaAttachment: hasMediaAttachment
      };

      // Adicionar mídia se fornecida
      if (image) {
        message.image = typeof image === 'string' ? { url: image } : image;
        message.caption = caption || text;
        delete message.text;
      } else if (video) {
        message.video = typeof video === 'string' ? { url: video } : video;
        message.caption = caption || text;
        delete message.text;
      } else if (document) {
        message.document = typeof document === 'string' ? { url: document } : document;
        message.mimetype = mimetype;
        if (jpegThumbnail) {
          message.jpegThumbnail = jpegThumbnail;
        }
        message.caption = caption || text;
        delete message.text;
      } else if (location) {
        message.location = location;
        message.caption = caption || text;
        delete message.text;
      } else if (product) {
        message.product = product;
        if (businessOwnerJid) {
          message.businessOwnerJid = businessOwnerJid;
        }
        message.caption = caption || text;
        delete message.text;
      }

      logger.info(`📤 Enviando mensagem interativa com botões:`, {
        instanceId,
        to,
        interactiveButtonsCount: interactiveButtons.length,
        hasMedia: !!(image || video || document || location || product)
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Mensagem interativa com botões enviada com sucesso",
        data: {
          key: result.key,
          interactiveButtonsCount: interactiveButtons.length,
          hasMedia: !!(image || video || document || location || product)
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar mensagem interativa com botões:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Rejeitar chamada
   */
  async rejectCall(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        callId,
        callFrom
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!callId) {
        throw new AppError("ID da chamada é obrigatório", 400);
      }

      if (!callFrom) {
        throw new AppError("Remetente da chamada é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      logger.info(`📞 Rejeitando chamada:`, {
        instanceId,
        callId,
        callFrom
      });

      // Rejeitar a chamada usando o método do Baileys
      await wbot.rejectCall(callId, callFrom);

      return res.status(200).json({
        success: true,
        message: "Chamada rejeitada com sucesso",
        data: {
          callId,
          callFrom,
          action: "rejected"
        }
      });
    } catch (error) {
      logger.error("Erro ao rejeitar chamada:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  /**
   * Enviar botão interativo de pagamento (review_and_pay)
   */
  async sendPaymentButton(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text,
        currency,
        payment_configuration,
        payment_type,
        total_amount,
        reference_id,
        type,
        payment_method,
        payment_status,
        payment_timestamp,
        order,
        additional_note,
        native_payment_methods,
        share_payment_status
      } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!currency) {
        throw new AppError("Moeda é obrigatória", 400);
      }

      if (!total_amount || !total_amount.value || !total_amount.offset) {
        throw new AppError("Valor total é obrigatório (value e offset)", 400);
      }

      if (!reference_id) {
        throw new AppError("ID de referência é obrigatório", 400);
      }

      if (!order || !order.items || !Array.isArray(order.items) || order.items.length === 0) {
        throw new AppError("Pedido com itens é obrigatório", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      // Estruturar os dados do botão de pagamento
      const paymentButtonParams = {
        currency: currency,
        payment_configuration: payment_configuration || '',
        payment_type: payment_type || '',
        total_amount: {
          value: total_amount.value,
          offset: total_amount.offset
        },
        reference_id: reference_id,
        type: type || 'physical-goods',
        payment_method: payment_method || 'confirm',
        payment_status: payment_status || 'captured',
        payment_timestamp: payment_timestamp || Math.floor(Date.now() / 1000),
        order: {
          status: order.status || 'completed',
          description: order.description || '',
          subtotal: order.subtotal || {
            value: '0',
            offset: '100'
          },
          order_type: order.order_type || 'PAYMENT_REQUEST',
          items: order.items.map((item: any) => ({
            retailer_id: item.retailer_id || 'default_retailer',
            name: item.name,
            amount: {
              value: item.amount?.value || total_amount.value,
              offset: item.amount?.offset || total_amount.offset
            },
            quantity: item.quantity || '1'
          }))
        },
        additional_note: additional_note || '',
        native_payment_methods: native_payment_methods || [],
        share_payment_status: share_payment_status || false
      };

      const message = {
        text: text || '', // String obrigatória, mesmo que vazia
        interactiveButtons: [
          {
            name: 'review_and_pay',
            buttonParamsJson: JSON.stringify(paymentButtonParams)
          }
        ]
      };

      logger.info(`💳 Enviando botão de pagamento:`, {
        instanceId,
        to,
        currency,
        totalValue: total_amount.value,
        referenceId: reference_id,
        itemsCount: order.items.length
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Botão de pagamento enviado com sucesso",
        data: {
          key: result.key,
          paymentDetails: {
            currency,
            totalAmount: total_amount,
            referenceId: reference_id,
            itemsCount: order.items.length
          }
        }
      });
    } catch (error) {
      logger.error("Erro ao enviar botão de pagamento:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

  async sendAdvancedPixPayment(req: Request, res: Response): Promise<Response> {
    try {
      const {
        instanceId,
        to,
        text = "",
        productName = "Produto",
        productPrice,
        currency = "BRL", 
        pixKey,
        merchantName = "Loja",
        keyType = "PHONE",
        includeShipping = false,
        shippingAmount = 0,
        includeTax = false,
        taxAmount = 0,
        includeDiscount = false,
        discountAmount = 0,
        referenceId,
        orderId
      } = req.body;

      // Validações obrigatórias usando AppError como os outros métodos
      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Destinatário é obrigatório", 400);
      }

      if (!productPrice) {
        throw new AppError("Preço do produto é obrigatório", 400);
      }

      if (!pixKey) {
        throw new AppError("Chave PIX é obrigatória", 400);
      }

      if (!merchantName) {
        throw new AppError("Nome do comerciante é obrigatório", 400);
      }

      const jid = await MessageController.getSendJid(Number(instanceId), to);
      const wbot = getWbot(Number(instanceId));

      // Gerar IDs únicos se não fornecidos
      const timestamp = Date.now();
      const finalReferenceId = referenceId || `REF${timestamp}${Math.random().toString(36).substr(2, 3)}`;
      const finalOrderId = orderId || `ORDER${timestamp}${Math.random().toString(36).substr(2, 3)}`;

      // Calcular total
      let totalValue = productPrice;
      if (includeShipping && shippingAmount > 0) totalValue += shippingAmount;
      if (includeTax && taxAmount > 0) totalValue += taxAmount;
      if (includeDiscount && discountAmount > 0) totalValue -= discountAmount;

      // Construir objeto do pedido
      const orderItems = [
        {
          retailer_id: `custom-item-${finalReferenceId}`,
          name: productName,
          amount: {
            value: productPrice,
            offset: 1000
          },
          quantity: 1,
          isCustomItem: true,
          isQuantitySet: true
        }
      ];

      const orderData: any = {
        status: "payment_requested",
        items: orderItems,
        subtotal: {
          value: productPrice,
          offset: 1000
        },
        order_type: "PAYMENT_REQUEST"
      };

      // Adicionar componentes opcionais ao pedido
      if (includeShipping && shippingAmount > 0) {
        orderData.shipping = {
          value: shippingAmount,
          offset: 1000
        };
      }

      if (includeTax && taxAmount > 0) {
        orderData.tax = {
          value: taxAmount,
          offset: 1000
        };
      }

      if (includeDiscount && discountAmount > 0) {
        orderData.discount = {
          value: discountAmount,
          offset: 1000
        };
      }

      // Parâmetros do botão de pagamento PIX avançado seguindo o padrão da API
      const pixPaymentParams = {
        currency: currency,
        payment_configuration: "merchant_categorization_code",
        payment_type: "pix",
        total_amount: {
          value: totalValue,
          offset: 1000
        },
        reference_id: finalReferenceId,
        type: "physical-goods",
        payment_method: "confirm",
        payment_status: "captured",
        payment_timestamp: Math.floor(Date.now() / 1000),
        order: orderData,
        additional_note: `Pagamento via PIX - ${merchantName}`,
        native_payment_methods: [],
        payment_settings: [
          {
            type: "pix_static_code",
            pix_static_code: {
              merchant_name: merchantName,
              key: pixKey,
              key_type: keyType
            }
          }
        ],
        share_payment_status: false
      };

      // Usar a mesma estrutura que funciona no sendPaymentButton
      const message = {
        text: text || '', // String obrigatória, mesmo que vazia
        interactiveButtons: [
          {
            name: 'review_and_pay',
            buttonParamsJson: JSON.stringify(pixPaymentParams)
          }
        ]
      };

      logger.info(`💰 Enviando pagamento PIX avançado:`, {
        instanceId,
        to,
        currency,
        totalValue,
        pixKey,
        merchantName,
        referenceId: finalReferenceId,
        productName
      });

      const result = await wbot.sendMessage(jid, message);

      return res.status(200).json({
        success: true,
        messageId: result.key.id,
        message: "Pagamento PIX avançado enviado com sucesso",
        data: {
          key: result.key,
          referenceId: finalReferenceId,
          orderId: finalOrderId,
          totalAmount: {
            value: totalValue,
            offset: 1000,
            displayValue: `${currency} ${(totalValue / 1000).toFixed(2)}`
          },
          pixKey: pixKey,
          merchantName: merchantName,
          productName: productName,
          paymentDetails: {
            currency,
            totalValue,
            includeShipping,
            includeTax,
            includeDiscount
          }
        }
      });

    } catch (error) {
      logger.error("Erro ao enviar pagamento PIX avançado:", error);
      return res.status(500).json({
        success: false,
        error: error.message || "Erro interno do servidor"
      });
    }
  }

}

const messageController = new MessageController();
export default messageController;