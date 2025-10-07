import { Router } from "express";
import PresenceController from "../controllers/PresenceController";
import { authMiddleware } from "../middleware/authMiddleware";

const presenceRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
presenceRoutes.use(authMiddleware);

/**
 * @route POST /api/presence/request/:instanceId
 * @description Solicita informações de presença de um contato específico
 * @param {string} instanceId - ID da instância WhatsApp
 * @body {object} { "to": "5511999999999" }
 * @example
 * POST /api/presence/request/1
 * {
 *   "to": "5511999999999"
 * }
 */
presenceRoutes.post("/request/:instanceId", PresenceController.requestPresence);

/**
 * @route PUT /api/presence/update/:instanceId
 * @description Atualiza a presença global da instância (para todos os contatos)
 * @param {string} instanceId - ID da instância WhatsApp
 * @body {object} { "presence": "available" | "unavailable" | "composing" | "recording" | "paused" }
 * @note Estados 'composing', 'recording', 'paused' funcionam melhor com sendPresenceToContact
 * @example
 * PUT /api/presence/update/1
 * {
 *   "presence": "available"
 * }
 */
presenceRoutes.put("/update/:instanceId", PresenceController.updatePresence);

/**
 * @route POST /api/presence/send-to-contact/:instanceId
 * @description Envia presença direcionada a um contato específico
 * @param {string} instanceId - ID da instância WhatsApp
 * @body {object} { "to": "5511999999999", "presence": "composing" | "recording" | "paused" | "available" | "unavailable" }
 * @note 'composing'/'recording'/'paused' são enviados via chatstate (mais efetivo)
 * @note 'available'/'unavailable' são enviados via presence (menos efetivo direcionado)
 * @example
 * POST /api/presence/send-to-contact/1
 * {
 *   "to": "5511999999999",
 *   "presence": "composing"
 * }
 */
presenceRoutes.post("/send-to-contact/:instanceId", PresenceController.sendPresenceToContact);

/**
 * @route POST /api/presence/stop-to-contact/:instanceId
 * @description Para de enviar presença para um contato específico (equivale a pausar "digitando")
 * @param {string} instanceId - ID da instância WhatsApp
 * @body {object} { "to": "5511999999999" }
 * @example
 * POST /api/presence/stop-to-contact/1
 * {
 *   "to": "5511999999999"
 * }
 */
presenceRoutes.post("/stop-to-contact/:instanceId", PresenceController.stopPresenceToContact);

export default presenceRoutes; 