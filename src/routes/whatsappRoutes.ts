import { Router } from "express";
import WhatsAppController from "../controllers/WhatsAppController";
import { authMiddleware } from "../middleware/authMiddleware";

const whatsappRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
whatsappRoutes.use(authMiddleware);

// Listar todas as instâncias
whatsappRoutes.get("/", WhatsAppController.index);

// Criar nova instância
whatsappRoutes.post("/", WhatsAppController.store);

// Obter detalhes de uma instância
whatsappRoutes.get("/:whatsappId", WhatsAppController.show);

// Remover uma instância
whatsappRoutes.delete("/:whatsappId", WhatsAppController.remove); 

// Solicitar novo QR Code para uma instância
whatsappRoutes.post("/qrcode/:whatsappId", WhatsAppController.requestQrCode);

// Obter QR Code de uma instância
whatsappRoutes.get("/qrcode/:whatsappId", WhatsAppController.getQrCode);

// Solicitar Pairing Code para uma instância
whatsappRoutes.post("/pairing-code/:whatsappId", WhatsAppController.requestPairingCode);

// **ROTAS REMOVIDAS**: health e reconnect
// Use as rotas básicas de status e reconexão através de /qrcode/

export default whatsappRoutes;