import { Request, Response } from "express";
import { 
  getWbot, 
  initWASocket, 
  removeWbot, 
  requestPairingCode
} from "../wbot";
import Whatsapp from "../models/Whatsapp";
import AppError from "../errors/AppError";
import { logger } from "../utils/logger";

interface WhatsappData {
  name: string;
}

class WhatsAppController {
  async index(req: Request, res: Response): Promise<Response> {
    try {
      const whatsapps = await Whatsapp.findAll();
      return res.status(200).json(whatsapps);
    } catch (err) {
      logger.error(err);
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async show(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada");
      }

      return res.status(200).json(whatsapp);
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async store(req: Request, res: Response): Promise<Response> {
    let createdWhatsapp = null;
    
    try {
      const { name }: WhatsappData = req.body;

      if (!name) {
        throw new AppError("Nome da instância é obrigatório");
      }

      const whatsappExists = await Whatsapp.findOne({
        where: { name }
      });

      if (whatsappExists) {
        throw new AppError("Já existe uma instância com este nome");
      }

      createdWhatsapp = await Whatsapp.create({
        name,
        status: "PENDING"
      });

      // Enviar webhook para status PENDING inicial
      try {
        const { triggerWebhook } = await import("../wbot");
        await triggerWebhook(createdWhatsapp.id, "status.update", {
          id: createdWhatsapp.id,
          name: createdWhatsapp.name,
          status: "PENDING",
          qrcode: "",
          updatedAt: createdWhatsapp.updatedAt
        });
        logger.info(`📤 [${createdWhatsapp.id}] Webhook enviado para status PENDING inicial`);
      } catch (webhookError) {
        logger.warn(`⚠️ [${createdWhatsapp.id}] Erro ao enviar webhook PENDING: ${webhookError.message}`);
      }

      // Iniciar sessão e aguardar pela geração do QR code
      try {
        // **NOVA INSTÂNCIA** - Sempre pode gerar QR code
        
        initWASocket(createdWhatsapp);
        logger.info(`Sessão iniciada com sucesso para ${name} (ID: ${createdWhatsapp.id})`);
        
        // Aguardar até que o QR code seja gerado ou a conexão seja estabelecida
        const timeout = 30000; // 30 segundos de timeout
        const pollingInterval = 1000; // Verificar a cada 1 segundo
        const startTime = Date.now();
        
        let qrcodeGenerated = false;
        
        while (!qrcodeGenerated && (Date.now() - startTime) < timeout) {
          // Buscar a instância atualizada no banco
          const updatedWhatsapp = await Whatsapp.findByPk(createdWhatsapp.id);
          
          if (!updatedWhatsapp) {
            throw new AppError("Falha ao buscar a instância atualizada");
          }
          
          // Verificar se o QR code foi gerado ou se a conexão foi estabelecida
          if (updatedWhatsapp.qrcode) {
            return res.status(200).json({
              id: updatedWhatsapp.id,
              name: updatedWhatsapp.name,
              status: updatedWhatsapp.status,
              qrcode: updatedWhatsapp.qrcode
            });
          } else if (updatedWhatsapp.status === "CONNECTED") {
            return res.status(200).json({
              id: updatedWhatsapp.id,
              name: updatedWhatsapp.name,
              status: updatedWhatsapp.status,
              message: "Conexão estabelecida sem necessidade de QR code"
            });
          }
          
          // Aguardar antes de tentar novamente
          await new Promise(resolve => setTimeout(resolve, pollingInterval));
        }
        
        // Se chegou aqui, o timeout foi atingido, mas enviamos pelo menos os dados da instância criada
        const fallbackWhatsapp = await Whatsapp.findByPk(createdWhatsapp.id);
        
        if (fallbackWhatsapp?.qrcode) {
          // Se por acaso o QR code foi gerado entre a última verificação e esta, retornamos
          return res.status(200).json({
            id: fallbackWhatsapp.id,
            name: fallbackWhatsapp.name,
            status: fallbackWhatsapp.status,
            qrcode: fallbackWhatsapp.qrcode
          });
        } else {
          // Caso contrário, retornamos uma resposta informando que a instância foi criada
          // mas o QR code ainda não está pronto
          return res.status(202).json({
            id: createdWhatsapp.id,
            name: createdWhatsapp.name,
            status: "PENDING",
            message: "Instância criada, mas o QR code ainda não está disponível. Use a rota GET /whatsapp/qrcode/{id} para verificar novamente."
          });
        }
      } catch (error) {
        logger.error(`Erro ao iniciar sessão para ${name} (ID: ${createdWhatsapp.id}):`, error);
        
        // Mesmo com erro, retornamos a instância criada para que o usuário possa tentar
        // solicitar o QR code novamente
        return res.status(500).json({
          id: createdWhatsapp.id,
          name: createdWhatsapp.name,
          error: "Falha ao iniciar a sessão",
          message: error.message,
          tip: "Tente solicitar um novo QR code usando a rota POST /whatsapp/qrcode/{id}"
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

  async remove(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada");
      }

      try {
        logger.info(`Removendo sessão ${whatsapp.name} (ID: ${whatsapp.id})`);
        await removeWbot(whatsapp.id);
      } catch (err) {
        logger.error(`Erro ao remover sessão ${whatsapp.name} (ID: ${whatsapp.id}):`, err);
      }

      await whatsapp.destroy();
      logger.info(`Sessão ${whatsapp.name} (ID: ${whatsapp.id}) deletada com sucesso`);

      return res.status(200).json({ message: "Sessão deletada com sucesso" });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async requestQrCode(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const { force } = req.body; // Permitir força via body
      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada");
      }

      // **VERIFICAÇÃO INTELIGENTE DE STATUS** - Permitir força quando solicitado
      if (whatsapp.status === "CONNECTED" && !force) {
        logger.info(`${whatsapp.name} (ID: ${whatsapp.id}) já está CONNECTED - retornando sucesso sem gerar novo QR`);
        return res.status(200).json({
          id: whatsapp.id,
          status: whatsapp.status,
          message: "Sessão já está conectada. QR code não é necessário.",
          success: true,
          tip: "Use { 'force': true } no body da requisição para forçar um novo QR code"
        });
      }

      try {

        const actionType = force ? "forçada" : "normal";
        logger.info(`Gerando QR Code ${actionType} para ${whatsapp.name} (ID: ${whatsapp.id}) - Status atual: ${whatsapp.status}`);
        
        // **SOLICITAÇÃO EXPLÍCITA VIA API** - Removendo sessão anterior se necessário
        
        // **PERMITIR FORÇAR NOVO QR MESMO QUANDO CONNECTED**
        if (force || whatsapp.status !== "CONNECTED") {
          // Limpar a sessão anterior
          await removeWbot(whatsapp.id);
          await whatsapp.update({ status: "PENDING", qrcode: "", retries: 0 });
          
          // Enviar webhook para status PENDING
          try {
            const { triggerWebhook } = await import("../wbot");
            await triggerWebhook(whatsapp.id, "status.update", {
              id: whatsapp.id,
              name: whatsapp.name,
              status: "PENDING",
              qrcode: "",
              updatedAt: new Date()
            });
            logger.info(`📤 [${whatsapp.id}] Webhook enviado para status PENDING (requestQrCode)`);
          } catch (webhookError) {
            logger.warn(`⚠️ [${whatsapp.id}] Erro ao enviar webhook PENDING: ${webhookError.message}`);
          }
        }
        
        // Iniciar nova sessão
        initWASocket(whatsapp);
        
        // Aguardar até que o QR code seja gerado
        const timeout = 30000; // 30 segundos de timeout
        const pollingInterval = 1000; // Verificar a cada 1 segundo
        const startTime = Date.now();
        
        let qrcodeGenerated = false;
        
        while (!qrcodeGenerated && (Date.now() - startTime) < timeout) {
          // Buscar a instância atualizada no banco
          const updatedWhatsapp = await Whatsapp.findByPk(whatsapp.id);
          
          if (!updatedWhatsapp) {
            throw new AppError("Falha ao buscar a instância atualizada");
          }
          
          // Verificar se o QR code foi gerado
          if (updatedWhatsapp.qrcode) {
            qrcodeGenerated = true;
            logger.info(`QR Code gerado com sucesso para ${whatsapp.name} (ID: ${whatsapp.id})`);
            return res.status(200).json({ 
              id: updatedWhatsapp.id,
              status: updatedWhatsapp.status,
              qrcode: updatedWhatsapp.qrcode,
              success: true
            });
          } else if (updatedWhatsapp.status === "CONNECTED" && !force) {
            qrcodeGenerated = true;
            logger.info(`Conexão estabelecida para ${whatsapp.name} (ID: ${whatsapp.id}) sem necessidade de QR code`);
            return res.status(200).json({
              id: updatedWhatsapp.id,
              status: updatedWhatsapp.status,
              message: "Conexão estabelecida sem necessidade de QR code",
              success: true
            });
          }
          
          // Aguardar antes de tentar novamente
          await new Promise(resolve => setTimeout(resolve, pollingInterval));
        }
        
        // Verificação final antes de desistir
        const finalCheck = await Whatsapp.findByPk(whatsapp.id);
        if (finalCheck?.qrcode) {
          return res.status(200).json({ 
            id: finalCheck.id,
            status: finalCheck.status,
            qrcode: finalCheck.qrcode,
            success: true
          });
        }
        
        // Timeout atingido sem QR code
        return res.status(202).json({
          id: whatsapp.id,
          status: "PENDING",
          message: "Solicitação de QR code em andamento, mas ainda não disponível. Tente novamente em alguns segundos.",
          success: false
        });
      } catch (err) {
        logger.error(`Erro ao gerar QR Code para ${whatsapp.name} (ID: ${whatsapp.id}):`, err);
        return res.status(500).json({ 
          error: "Falha ao gerar QR Code",
          message: err.message,
          id: whatsapp.id,
          success: false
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

  async getQrCode(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada");
      }

      if (!whatsapp.qrcode) {
        if (whatsapp.status === "CONNECTED") {
          return res.status(200).json({ 
            id: whatsapp.id,
            status: whatsapp.status,
            message: "Sessão já está conectada, QR code não é necessário" 
          });
        }
        
        return res.status(404).json({ 
          id: whatsapp.id,
          status: whatsapp.status,
          error: "QR Code ainda não disponível",
          tip: "Use a rota POST /whatsapp/qrcode/:id para solicitar um novo QR code" 
        });
      }

      return res.status(200).json({ 
        id: whatsapp.id,
        status: whatsapp.status,
        qrcode: whatsapp.qrcode 
      });
    } catch (err) {
      logger.error(err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  async requestPairingCode(req: Request, res: Response): Promise<Response> {
    try {
      const { whatsappId } = req.params;
      const { phoneNumber } = req.body;

      if (!phoneNumber) {
        throw new AppError("Número de telefone é obrigatório", 400);
      }

      // Validar formato do número (apenas números)
      const cleanNumber = phoneNumber.replace(/\D/g, '');
      if (!cleanNumber || cleanNumber.length < 10) {
        throw new AppError("Número de telefone inválido. Use apenas números com código do país (ex: 5516999999999)", 400);
      }

      const whatsapp = await Whatsapp.findByPk(whatsappId);

      if (!whatsapp) {
        throw new AppError("Sessão não encontrada", 404);
      }

      try {
        // Usar a nova implementação otimizada de pairing code
        const result = await requestPairingCode(whatsapp.id, cleanNumber);
        
        return res.status(200).json({
          id: whatsapp.id,
          name: whatsapp.name,
          status: "PAIRING",
          pairingCode: result.pairingCode,
          phoneNumber: cleanNumber,
          message: result.message,
          expiresIn: 120000, // 2 minutos
          instructions: [
            "1. Abra o WhatsApp no seu celular",
            "2. Vá em Configurações > Dispositivos conectados",
            "3. Toque em 'Conectar um dispositivo'",
            "4. Toque em 'Conectar com número de telefone'",
            "5. Digite o código: " + result.pairingCode
          ]
        });
        
      } catch (err) {
        logger.error(`Erro ao gerar Pairing Code para ${whatsapp.name} (ID: ${whatsapp.id}):`, err);
        
        return res.status(500).json({ 
          error: "Falha ao gerar Pairing Code",
          message: err.message,
          id: whatsapp.id,
          tip: "Verifique se o número está correto e tente novamente"
        });
      }
    } catch (err) {
      logger.error("Erro no requestPairingCode:", err);
      if (err instanceof AppError) {
        return res.status(err.statusCode).json({ error: err.message });
      }
      return res.status(500).json({ error: "Erro interno do servidor" });
    }
  }

  // **FUNÇÕES REMOVIDAS**: getConnectionHealth e forceReconnect
  // Essas funções foram removidas do wbot.ts simplificado
  // Use as rotas básicas de status e reconexão através de requestQrCode
}

export default new WhatsAppController();