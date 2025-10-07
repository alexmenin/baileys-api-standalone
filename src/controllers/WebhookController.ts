import { Request, Response } from "express";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";
import { getWbot, setInstanceWebhook, getInstanceWebhook } from "../wbot";
import Whatsapp from "../models/Whatsapp";
import { DEFAULT_WEBHOOK_EVENTS } from "../config/webhook";

class WebhookController {
  async setWebhook(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId, url } = req.body;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      if (!url) {
        throw new AppError("URL do webhook é obrigatória", 400);
      }

      // Validação adicional para a URL
      try {
        new URL(url);
      } catch (error) {
        throw new AppError("URL do webhook é inválida", 400);
      }

      // Verificar se a instância existe usando Whatsapp.findByPk
      const whatsapp = await Whatsapp.findByPk(Number(instanceId));
      if (!whatsapp) {
        throw new AppError("Instância não encontrada", 404);
      }

      // Configurar o webhook - enviando todos os eventos disponíveis por padrão
      await setInstanceWebhook(Number(instanceId), url);

      logger.info(`Webhook configurado para instância ${instanceId}: ${url}`);

      return res.status(200).json({
        status: "success",
        message: "Webhook configurado com sucesso para todos os eventos",
        webhook: {
          instanceId,
          url,
          events: DEFAULT_WEBHOOK_EVENTS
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

  async getWebhook(req: Request, res: Response): Promise<Response> {
    try {
      const { instanceId } = req.params;

      if (!instanceId) {
        throw new AppError("ID da instância é obrigatório", 400);
      }

      // Verificar se a instância existe
      const whatsapp = await Whatsapp.findByPk(Number(instanceId));
      if (!whatsapp) {
        throw new AppError("Instância não encontrada", 404);
      }

      // Obter a configuração do webhook
      const webhookUrl = await getInstanceWebhook(Number(instanceId));

      if (!webhookUrl) {
        return res.status(404).json({
          status: "error",
          message: "Nenhum webhook configurado para esta instância"
        });
      }

      logger.debug(`Webhook encontrado para instância ${instanceId}: ${webhookUrl}`);

      return res.status(200).json({
        status: "success",
        webhook: {
          instanceId: Number(instanceId),
          url: webhookUrl,
          events: DEFAULT_WEBHOOK_EVENTS // Todos os eventos são enviados por padrão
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

export default new WebhookController(); 