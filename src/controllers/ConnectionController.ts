import { Request, Response } from "express";
import { getWbot } from "../wbot";
import Whatsapp from "../models/Whatsapp";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";

class ConnectionController {
  async checkStatus(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada");
      }

      // Verificar se existe sessão ativa
      let connected = false;
      try {
        const session = getWbot(whatsapp.id);
        connected = !!session && session.connectionState === 'open';
      } catch (error) {
        // Sessão não encontrada - não conectada
        connected = false;
      }

      return res.status(200).json({
        id: whatsapp.id,
        name: whatsapp.name,
        status: whatsapp.status,
        connected: connected,
        lastCheck: new Date().toISOString()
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

export default new ConnectionController(); 