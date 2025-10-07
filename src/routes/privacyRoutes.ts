import { Router } from "express";
import PrivacyController from "../controllers/PrivacyController";
import { authMiddleware } from "../middleware/authMiddleware";

const privacyRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
privacyRoutes.use(authMiddleware);

// Bloquear ou desbloquear um contato
privacyRoutes.post("/block", PrivacyController.blockUser);

// Obter configurações de privacidade
privacyRoutes.get("/settings/:instanceId", PrivacyController.getPrivacySettings);

// Obter lista de bloqueados
privacyRoutes.get("/blocklist/:instanceId", PrivacyController.getBlocklist);

// Atualizar configurações de privacidade
privacyRoutes.post("/last-seen", PrivacyController.updateLastSeenPrivacy);
privacyRoutes.post("/online", PrivacyController.updateOnlinePrivacy);
privacyRoutes.post("/profile-picture", PrivacyController.updateProfilePicturePrivacy);
privacyRoutes.post("/status", PrivacyController.updateStatusPrivacy);
privacyRoutes.post("/read-receipts", PrivacyController.updateReadReceiptsPrivacy);
privacyRoutes.post("/groups-add", PrivacyController.updateGroupsAddPrivacy);
privacyRoutes.post("/disappearing-mode", PrivacyController.updateDefaultDisappearingMode);

export default privacyRoutes; 