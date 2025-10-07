import { Request, Response } from "express";
import { getWbot } from "../wbot";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import fs from "fs";
import path from "path";
import mime from "mime-types";
import multer from "multer";

// Configurar o multer para lidar com os uploads
const upload = multer({
  dest: path.resolve(__dirname, "..", "..", "temp")
});

// Middleware para processar uploads
const uploadMiddleware = upload.single("file");

interface MulterRequest extends Request {
  file: any;
}

class GroupController {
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

  async createGroup(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupName, participants } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupName) {
        throw new AppError("Nome do grupo é obrigatório", 400);
      }

      if (!participants || !Array.isArray(participants) || participants.length === 0) {
        throw new AppError("É necessário fornecer pelo menos um participante", 400);
      }

      const wbot = getWbot(Number(instanceId));

      // Formatar os JIDs dos participantes
      const formattedParticipants = participants.map(p => GroupController.formatToJid(p));

      // Criar o grupo
      const group = await wbot.groupCreate(groupName, formattedParticipants);

      return res.status(200).json({
        status: "success",
        groupId: group.id,
        message: "Grupo criado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateParticipants(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId, participants, action } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      if (!participants || !Array.isArray(participants) || participants.length === 0) {
        throw new AppError("É necessário fornecer pelo menos um participante", 400);
      }

      if (!action || !["add", "remove", "promote", "demote"].includes(action)) {
        throw new AppError("Ação inválida", 400);
      }

      const wbot = getWbot(Number(instanceId));

      // Formatar os JIDs dos participantes
      const formattedParticipants = participants.map(p => GroupController.formatToJid(p));

      // Executar a ação
      await wbot.groupParticipantsUpdate(groupId, formattedParticipants, action);

      const actionText = {
        add: "adicionados",
        remove: "removidos",
        promote: "promovidos",
        demote: "rebaixados"
      }[action];

      return res.status(200).json({
        status: "success",
        message: `Participantes ${actionText} com sucesso`
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateGroupSubject(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId, subject } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      if (!subject) {
        throw new AppError("Nome do grupo é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.groupUpdateSubject(groupId, subject);

      return res.status(200).json({
        status: "success",
        message: "Nome do grupo atualizado com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateGroupDescription(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId, description } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      if (!description) {
        throw new AppError("Descrição do grupo é obrigatória", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.groupUpdateDescription(groupId, description);

      return res.status(200).json({
        status: "success",
        message: "Descrição do grupo atualizada com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateGroupSettings(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId, setting } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      if (!setting || !["announcement", "not_announcement", "locked", "unlocked"].includes(setting)) {
        throw new AppError("Configuração inválida", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.groupSettingUpdate(groupId, setting);

      const settingText = {
        announcement: "apenas administradores podem enviar mensagens",
        not_announcement: "todos podem enviar mensagens",
        locked: "apenas administradores podem alterar configurações",
        unlocked: "todos podem alterar configurações"
      }[setting];

      return res.status(200).json({
        status: "success",
        message: `Configuração do grupo atualizada para: ${settingText}`
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async leaveGroup(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.groupLeave(groupId);

      return res.status(200).json({
        status: "success",
        message: "Saiu do grupo com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getInviteCode(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const code = await wbot.groupInviteCode(groupId);

      return res.status(200).json({
        status: "success",
        code,
        inviteUrl: `https://chat.whatsapp.com/${code}`
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async revokeInviteCode(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const code = await wbot.groupRevokeInvite(groupId);

      return res.status(200).json({
        status: "success",
        code,
        inviteUrl: `https://chat.whatsapp.com/${code}`,
        message: "Código de convite revogado e novo código gerado"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async joinGroup(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, code } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!code) {
        throw new AppError("Código de convite é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      // Remover o prefixo do URL se presente
      const inviteCode = code.replace("https://chat.whatsapp.com/", "");

      const groupId = await wbot.groupAcceptInvite(inviteCode);

      return res.status(200).json({
        status: "success",
        groupId,
        message: "Entrou no grupo com sucesso"
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getGroupInfo(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      const metadata = await wbot.groupMetadata(groupId);

      return res.status(200).json({
        status: "success",
        metadata
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async getGroupInfoByCode(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, code } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!code) {
        throw new AppError("Código de convite é obrigatório", 400);
      }

      const wbot = getWbot(Number(instanceId));

      // Remover o prefixo do URL se presente
      const inviteCode = code.replace("https://chat.whatsapp.com/", "");

      const metadata = await wbot.groupGetInviteInfo(inviteCode);

      return res.status(200).json({
        status: "success",
        metadata
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async updateGroupProfilePic(req: Request, res: Response): Promise<Response> {
    try {
      // Usar multer para processar o upload
      return new Promise((resolve, reject) => {
        uploadMiddleware(req, res, async (err) => {
          if (err) {
            return res.status(400).json({ error: err.message });
          }

          const { instanceId, groupId } = req.body;
          const file = (req as MulterRequest).file;

          if (!instanceId) {
            return res.status(400).json({ error: "ID da instância é obrigatório" });
          }

          if (!groupId) {
            return res.status(400).json({ error: "ID do grupo é obrigatório" });
          }

          if (!file) {
            return res.status(400).json({ error: "Arquivo é obrigatório" });
          }

          try {
            const wbot = getWbot(Number(instanceId));
            const fileContent = fs.readFileSync(file.path);

            // Atualizar foto de perfil do grupo
            await wbot.updateProfilePicture(groupId, fileContent);

            // Remover o arquivo temporário
            fs.unlinkSync(file.path);

            return res.status(200).json({
              status: "success",
              message: "Foto de perfil do grupo atualizada com sucesso"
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
        });
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async toggleEphemeral(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, groupId, ephemeralExpiration } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!groupId) {
        throw new AppError("ID do grupo é obrigatório", 400);
      }

      if (ephemeralExpiration === undefined) {
        throw new AppError("Tempo de expiração é obrigatório (0 para desativar)", 400);
      }

      const wbot = getWbot(Number(instanceId));

      await wbot.groupToggleEphemeral(groupId, ephemeralExpiration);

      let message;
      if (ephemeralExpiration === 0) {
        message = "Mensagens temporárias desativadas";
      } else {
        const days = ephemeralExpiration === 86400 ? "24 horas" : 
                     ephemeralExpiration === 604800 ? "7 dias" : 
                     ephemeralExpiration === 7776000 ? "90 dias" : 
                     `${ephemeralExpiration} segundos`;
        message = `Mensagens temporárias ativadas para ${days}`;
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

export default new GroupController();