import { Request, Response } from "express";
import { getWbot } from "../wbot";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import ContactMappingService from "../services/ContactMappingService";

class PrivacyController {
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

  // Função estática para formatar identificador para JID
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

  // Função estática para obter JID preferido (LID se mapeado)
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

  async blockUser(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, jid, action } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!jid) {
        throw new AppError("JID do contato é obrigatório", 400);
      }

      if (!action || !["block", "unblock"].includes(action)) {
        throw new AppError("Ação inválida (deve ser 'block' ou 'unblock')", 400);
      }

      // Obter JID preferido (LID se mapeado)
      const formattedJid = await PrivacyController.getSendJid(Number(instanceId), jid);

      const wbot = getWbot(Number(instanceId));

      await wbot.updateBlockStatus(formattedJid, action);

      return res.status(200).json({
        status: "success",
        message: action === "block" ? "Contato bloqueado com sucesso" : "Contato desbloqueado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getPrivacySettings(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const settings = await wbot.fetchPrivacySettings(true);

      return res.status(200).json({
        status: "success",
        settings
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getBlocklist(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const blocklist = await wbot.fetchBlocklist();

      return res.status(200).json({
        status: "success",
        blocklist
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateLastSeenPrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "contacts", "contact_blacklist", "none"].includes(value)) {
        throw new AppError("Valor inválido para privacidade do visto por último", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateLastSeenPrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade do visto por último atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateOnlinePrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "match_last_seen"].includes(value)) {
        throw new AppError("Valor inválido para privacidade de online", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateOnlinePrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade de online atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateProfilePicturePrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "contacts", "contact_blacklist", "none"].includes(value)) {
        throw new AppError("Valor inválido para privacidade da foto de perfil", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateProfilePicturePrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade da foto de perfil atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateStatusPrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "contacts", "contact_blacklist", "none"].includes(value)) {
        throw new AppError("Valor inválido para privacidade do status", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateStatusPrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade do status atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateReadReceiptsPrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "none"].includes(value)) {
        throw new AppError("Valor inválido para privacidade das confirmações de leitura", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateReadReceiptsPrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade das confirmações de leitura atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateGroupsAddPrivacy(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, value } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!value || !["all", "contacts", "contact_blacklist"].includes(value)) {
        throw new AppError("Valor inválido para privacidade de adição em grupos", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateGroupsAddPrivacy(value);

      return res.status(200).json({
        status: "success",
        message: "Privacidade de adição em grupos atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateDefaultDisappearingMode(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, ephemeral } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      // Verificar se o valor é um dos valores permitidos
      if (![0, 86400, 604800, 7776000].includes(ephemeral)) {
        throw new AppError("Valor inválido para o modo padrão de mensagens temporárias", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.updateDefaultDisappearingMode(ephemeral);

      let message;
      if (ephemeral === 0) {
        message = "Modo padrão de mensagens temporárias desativado";
      } else {
        const days = ephemeral === 86400 ? "24 horas" : 
                    ephemeral === 604800 ? "7 dias" : 
                    ephemeral === 7776000 ? "90 dias" : 
                    `${ephemeral} segundos`;
        message = `Modo padrão de mensagens temporárias definido para ${days}`;
      }

      return res.status(200).json({
        status: "success",
        message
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

export default new PrivacyController();