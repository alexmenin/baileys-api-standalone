import { Router } from "express";
import MessageController from "../controllers/MessageController";
import { authMiddleware } from "../middleware/authMiddleware";
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { getTempDir, registerTempFile } from "../utils/tempFileManager";

// Configuração otimizada do multer com gerenciamento de arquivos temporários
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    // Usar diretório específico baseado no tipo de arquivo
    let tempDir: string;
    
    if (file.mimetype.startsWith('audio/')) {
      tempDir = getTempDir('AUDIO');
    } else if (file.mimetype.startsWith('image/')) {
      tempDir = getTempDir('IMAGES');
    } else if (file.mimetype.startsWith('video/')) {
      tempDir = getTempDir('VIDEOS');
    } else {
      tempDir = getTempDir('DOCUMENTS');
    }
    
    cb(null, tempDir);
  },
  filename: (req, file, cb) => {
    // Gerar nome único e seguro
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
    const extension = path.extname(file.originalname);
    const safeName = file.originalname.replace(/[^a-zA-Z0-9.-]/g, '_');
    const baseName = path.basename(safeName, extension);
    cb(null, `${baseName}-${uniqueSuffix}${extension}`);
  }
});

const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB
  }
});

// Middleware personalizado para aceitar tanto 'file' quanto 'media'
const uploadSingle = (req: any, res: any, next: any) => {
  const singleUpload = upload.single('file');
  singleUpload(req, res, (err) => {
    if (err) {
      // Se falhou com 'file', tentar com 'media'
      const mediaUpload = upload.single('media');
      mediaUpload(req, res, next);
    } else {
      next();
    }
  });
};

// Middleware para múltiplos arquivos
const uploadMultiple = (req: any, res: any, next: any) => {
  const multipleUpload = upload.array('files', 10);
  multipleUpload(req, res, (err) => {
    if (err) {
      // Se falhou com 'files', tentar com 'media'
      const mediaUpload = upload.array('media', 10);
      mediaUpload(req, res, next);
    } else {
      next();
    }
  });
};

const messageRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
messageRoutes.use(authMiddleware);

// Rota para enviar mensagem de texto
messageRoutes.post("/send", MessageController.sendMessage);

// Rota para enviar mídia (com upload) - aceita tanto 'file' quanto 'media'
messageRoutes.post("/media", uploadSingle, MessageController.sendMedia);

// Rota para enviar mensagem com botões
messageRoutes.post("/buttons", MessageController.sendButton);

// Rota para enviar mensagem com lista
messageRoutes.post("/list", MessageController.sendList);

// Rota para enviar mensagem em broadcast
messageRoutes.post("/broadcast", MessageController.sendBroadcast);

// Rota para verificar se um número existe no WhatsApp
messageRoutes.post("/check-number", MessageController.checkNumber);

// Rota para obter a foto de perfil de um contato
messageRoutes.get("/profile-pic/:instanceId/:number", MessageController.getProfilePicture);

// Novas rotas
// Rota para enviar enquete
messageRoutes.post("/poll", MessageController.sendPoll);

// Rota para descriptografar voto de enquete
messageRoutes.post("/decrypt-poll-vote", MessageController.decryptPollVote);

// Rota para enviar reação a uma mensagem
messageRoutes.post("/reaction", MessageController.sendReaction);

// Rota para enviar localização
messageRoutes.post("/location", MessageController.sendLocation);

// Rota para enviar contato
messageRoutes.post("/contact", MessageController.sendContact);

// Rota para deletar mensagem
messageRoutes.post("/delete", MessageController.deleteMessage);

// Novas rotas implementadas
// Rota para enviar mensagem com visualização única (viewOnce) - com upload
messageRoutes.post("/viewonce", uploadSingle, MessageController.sendViewOnceMessage);

// Rota para enviar álbum (múltiplas mídias) - com upload múltiplo
messageRoutes.post("/album", uploadMultiple, MessageController.sendAlbumMessage);

// Rota para enviar mensagem interativa avançada
messageRoutes.post("/interactive", MessageController.sendInteractiveMessage);

// Rota para enviar buttons flow
messageRoutes.post("/buttons-flow", MessageController.sendButtonsFlow);

// Rota para encaminhar mensagem
messageRoutes.post("/forward", MessageController.forwardMessage);

// Rota para editar mensagem
messageRoutes.post("/edit", MessageController.editMessage);

// Rota para fixar/desfixar mensagem
messageRoutes.post("/pin", MessageController.pinMessage);

// Novas funcionalidades adicionadas
// Rota para enviar status com menções
messageRoutes.post("/status-mentions", MessageController.sendStatusMentions);

// Rota para enviar resultado de enquete
messageRoutes.post("/poll-result", MessageController.sendPollResult);

// Rota para enviar solicitação de pagamento
messageRoutes.post("/payment-request", MessageController.sendPaymentRequest);

// Rota para enviar mensagem de evento
messageRoutes.post("/event", MessageController.sendEventMessage);

// Rota para enviar mensagem interativa avançada
messageRoutes.post("/advanced-interactive", MessageController.sendAdvancedInteractive);

// Rota para enviar álbum de mídia
messageRoutes.post("/album", MessageController.sendAlbum);

// Rota para marcar mensagens como lidas/não lidas
messageRoutes.post("/readunread/:instanceId", MessageController.markReadUnread);

// ===== NOVAS FUNCIONALIDADES AVANÇADAS =====

// Rota para enviar mensagem PIX
messageRoutes.post("/pix", MessageController.sendPixMessage);

// Rota para enviar mensagem de produto
messageRoutes.post("/product", MessageController.sendProductMessage);

// Rota para enviar mensagem de pedido/order
messageRoutes.post("/order", MessageController.sendOrderMessage);

// Rota para enviar mensagem de chamada
messageRoutes.post("/call", MessageController.sendCallMessage);

// Rota para enviar convite de administrador
messageRoutes.post("/admin-invite", MessageController.sendAdminInvite);

// Rota para enviar convite de grupo
messageRoutes.post("/group-invite", MessageController.sendGroupInvite);

// Rota para compartilhar número de telefone
messageRoutes.post("/share-phone", MessageController.sharePhoneNumber);

// Rota para solicitar número de telefone
messageRoutes.post("/request-phone", MessageController.requestPhoneNumber);

// Rota para enviar mensagem de cartões
messageRoutes.post("/cards", MessageController.sendCardsMessage);

// Rota para enviar mensagem de template
messageRoutes.post("/template", MessageController.sendTemplateMessage);

// Rota para enviar mensagem de loja
messageRoutes.post("/shop", MessageController.sendShopMessage);

// Rota para enviar mensagem de coleção
messageRoutes.post("/collection", MessageController.sendCollectionMessage);

// Rota para manter mensagem (keep message)
messageRoutes.post("/keep", MessageController.keepMessage);

// Rota para enviar mensagem de flow (Galaxy Message)
messageRoutes.post("/flow", MessageController.sendFlowMessage);

// Rota para enviar mensagem de pagamento avançada
messageRoutes.post("/advanced-payment", MessageController.sendAdvancedPaymentMessage);

// ===== NOVAS ROTAS PARA BOTÕES =====

// Rota para enviar botão de resposta
messageRoutes.post("/button-reply", MessageController.sendButtonReply);

// Rota para enviar mensagem com botões simples
messageRoutes.post("/buttons-message", MessageController.sendButtonsMessage);

// Rota para enviar lista de botões
messageRoutes.post("/button-list", MessageController.sendButtonList);

// Rota para enviar lista de produtos
messageRoutes.post("/product-list", MessageController.sendProductList);

// Rota para enviar mensagem com cartões
messageRoutes.post("/cards-buttons", MessageController.sendCardsButtons);

// Rota para enviar botões de template
messageRoutes.post("/template-buttons", MessageController.sendTemplateButtons);

// Rota para enviar botões interativos
messageRoutes.post("/interactive-buttons", MessageController.sendInteractiveButtons);

// Rota para enviar botão de pagamento (review_and_pay)
messageRoutes.post("/payment-button", MessageController.sendPaymentButton);

// Rota para rejeitar chamada
messageRoutes.post("/reject-call", MessageController.rejectCall);

// Rota para enviar pagamento PIX avançado com review_and_pay
messageRoutes.post("/advanced-pix-payment", MessageController.sendAdvancedPixPayment);

export default messageRoutes;