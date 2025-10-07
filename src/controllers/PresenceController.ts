import { Request, Response } from "express";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import { getWbot } from "../wbot";
import ContactMappingService from "../services/ContactMappingService";

class PresenceController {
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
   * Obtém JID preferido (LID se mapeado)
   * @param instanceId - ID da instância
   * @param to - Número de telefone, LID ou JID
   * @returns JID preferido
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
      // Buscar mapeamento LID no banco de dados
      const preferredId = await ContactMappingService.getPreferredId(instanceId, searchId);
      
      // Se não encontrou com o searchId formatado, tentar com o ID original
      if (preferredId === searchId && searchId !== to) {
        const alternativeId = await ContactMappingService.getPreferredId(instanceId, to);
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
   * Obtém JID para envio, forçando s.whatsapp.net quando disponível
   * @param instanceId - ID da instância
   * @param to - Número de telefone, LID ou JID
   * @returns JID para envio (força s.whatsapp.net quando disponível)
   */
  private static async getSendJid(instanceId: number, to: string): Promise<string> {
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
      // Buscar mapeamento LID no banco de dados
      const preferredId = await ContactMappingService.getPreferredId(instanceId, searchId);
      
      // Se encontrou um LID mapeado, usar ele
      if (preferredId !== searchId && preferredId.includes('@lid')) {
        return preferredId;
      }
      
      // Para envio, sempre forçar s.whatsapp.net quando possível
      if (preferredId.includes('@lid')) {
        // Se o mapeamento retornou LID, tentar extrair o número original
        const originalNumber = preferredId.split('@')[0];
        if (!this.isLid(originalNumber)) {
          return `${originalNumber}@s.whatsapp.net`;
        }
        return preferredId; // Manter LID se não conseguir extrair número
      }
      
      // Se não encontrou com o searchId formatado, tentar com o ID original
      if (preferredId === searchId && searchId !== to) {
        const alternativeId = await ContactMappingService.getPreferredId(instanceId, to);
        if (alternativeId !== to && alternativeId.includes('@lid')) {
          const originalNumber = alternativeId.split('@')[0];
          if (!this.isLid(originalNumber)) {
            return `${originalNumber}@s.whatsapp.net`;
          }
          return alternativeId;
        }
      }
      
      // Garantir que números de telefone usem s.whatsapp.net
      if (preferredId.includes('@lid') && !this.isLid(preferredId.split('@')[0])) {
        return preferredId.replace('@lid', '@s.whatsapp.net');
      }
      
      return preferredId;
    } catch (error) {
      logger.warn(`Erro ao obter JID para envio para ${searchId}: ${error.message}`);
      return searchId;
    }
  }

  /**
   * Solicita informações de presença de um contato específico
   * @param req - Contém instanceId nos params e to (número do telefone) no body
   * @param res - Resposta da API
   */
  async requestPresence(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;
      const { to } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Número do destinatário é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await PresenceController.getSendJid(Number(instanceId), to);

      logger.info(`Solicitando presença do contato ${jid} via instância ${instanceId}`);

      // Verificar se a instância existe e está conectada
      try {
        getWbot(Number(instanceId));
      } catch (error) {
        throw new AppError("Instância não encontrada ou não está conectada", 404);
      }

      // Solicitar presença do contato
      const wsocket = getWbot(Number(instanceId));
      await wsocket.presenceSubscribe(jid);

      logger.info(`Solicitação de presença enviada com sucesso para ${jid}`);

      return res.status(200).json({
        status: "success",
        message: "Solicitação de presença enviada com sucesso",
        data: {
          instanceId: Number(instanceId),
          to,
          jid
        }
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Atualiza presença global do bot/usuário (para todos os contatos)
   * NOTA: 'available'/'unavailable' = status global
   * 'composing'/'recording'/'paused' = será ignorado (use sendPresenceToContact)
   * @param req - Contém instanceId nos params e presence no body
   * @param res - Resposta da API
   */
  async updatePresence(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;
      const { presence } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!presence || !["available", "unavailable", "composing", "recording", "paused"].includes(presence)) {
        throw new AppError("Estado de presença inválido", 400);
      }

      // Verificar se a instância existe e está conectada
      let wsocket;
      try {
        wsocket = getWbot(Number(instanceId));
      } catch (error) {
        throw new AppError("Instância não encontrada ou não está conectada", 404);
      }

      // Aviso para estados que necessitam destinatário
      const warningMessage = ['composing', 'recording', 'paused'].includes(presence) 
        ? " (AVISO: Estados 'composing', 'recording', 'paused' funcionam melhor com sendPresenceToContact)"
        : "";

      // Atualizar presença global
      await wsocket.sendPresenceUpdate(presence);

      return res.status(200).json({
        status: "success",
        message: `Presença atualizada para "${presence}" com sucesso${warningMessage}`,
        data: {
          instanceId: Number(instanceId),
          presence,
          isGlobal: true
        }
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Envia atualização de presença direcionada a um contato específico
   * NOTA: 'composing'/'recording'/'paused' = enviados via chatstate
   * 'available'/'unavailable' = enviados via presence (menos efetivo direcionado)
   * Útil para mostrar "digitando", "gravando" apenas para uma pessoa específica
   * @param req - Contém instanceId nos params, to (número do telefone) e presence no body
   * @param res - Resposta da API
   */
  async sendPresenceToContact(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;
      const { to, presence } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Número do destinatário é obrigatório", 400);
      }

      if (!presence || !["available", "unavailable", "composing", "recording", "paused"].includes(presence)) {
        throw new AppError("Estado de presença inválido", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await PresenceController.getSendJid(Number(instanceId), to);

      logger.info(`Enviando presença "${presence}" para ${jid} via instância ${instanceId}`);

      // Verificar se a instância existe e está conectada
      let wsocket;
      try {
        wsocket = getWbot(Number(instanceId));
      } catch (error) {
        throw new AppError("Instância não encontrada ou não está conectada", 404);
      }

      // Informação sobre o tipo de envio
      const sendType = ['composing', 'recording', 'paused'].includes(presence) 
        ? "chatstate" 
        : "presence";

      logger.info(`Tipo de envio determinado: ${sendType} para presença "${presence}"`);

      // Enviar presença direcionada ao contato específico
      await wsocket.sendPresenceUpdate(presence, jid);

      logger.info(`Presença "${presence}" enviada com sucesso para ${jid}`);

      return res.status(200).json({
        status: "success",
        message: `Presença "${presence}" enviada para ${to} com sucesso`,
        data: {
          instanceId: Number(instanceId),
          to,
          jid,
          presence,
          sendType,
          isDirected: true
        }
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  /**
   * Para de enviar presença para um contato específico
   * Equivale a parar de mostrar "digitando" para alguém
   * @param req - Contém instanceId nos params e to (número do telefone) no body
   * @param res - Resposta da API
   */
  async stopPresenceToContact(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;
      const { to } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!to) {
        throw new AppError("Número do destinatário é obrigatório", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const jid = await PresenceController.getSendJid(Number(instanceId), to);

      logger.info(`Pausando presença para ${jid} via instância ${instanceId}`);

      // Verificar se a instância existe e está conectada
      let wsocket;
      try {
        wsocket = getWbot(Number(instanceId));
      } catch (error) {
        throw new AppError("Instância não encontrada ou não está conectada", 404);
      }

      // Parar de enviar presença para o contato (enviando 'paused')
      await wsocket.sendPresenceUpdate('paused', jid);

      logger.info(`Presença pausada com sucesso para ${jid}`);

      return res.status(200).json({
        status: "success",
        message: `Presença pausada para ${to} com sucesso`,
        data: {
          instanceId: Number(instanceId),
          to,
          jid,
          presence: 'paused'
        }
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }
}

export default new PresenceController();