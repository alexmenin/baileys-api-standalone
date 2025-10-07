import { Router } from "express";
import WhatsAppVersionController from "../controllers/WhatsAppVersionController";

const router = Router();

/**
 * @swagger
 * /whatsapp-version:
 *   get:
 *     tags:
 *       - WhatsApp Version
 *     summary: Obtém informações sobre a versão atual do WhatsApp Web
 *     description: |
 *       Retorna informações detalhadas sobre a versão do WhatsApp Web sendo utilizada,
 *       incluindo se é a mais recente, fonte da informação (WPPConnect/Baileys) e cache.
 *     parameters:
 *       - in: query
 *         name: refresh
 *         schema:
 *           type: boolean
 *           default: false
 *         description: Força a atualização da versão ignorando o cache
 *     responses:
 *       200:
 *         description: Informações da versão obtidas com sucesso
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     version:
 *                       type: object
 *                       properties:
 *                         array:
 *                           type: array
 *                           items:
 *                             type: number
 *                           example: [2, 3000, 1024480144]
 *                         formatted:
 *                           type: string
 *                           example: "2.3000.1024480144"
 *                         isLatest:
 *                           type: boolean
 *                           example: true
 *                         source:
 *                           type: string
 *                           enum: [wppconnect, baileys, fallback]
 *                           example: "wppconnect"
 *                     cache:
 *                       type: object
 *                       properties:
 *                         cached:
 *                           type: boolean
 *                           example: true
 *                         expiresIn:
 *                           type: number
 *                           example: 1800000
 *                         expiresInMinutes:
 *                           type: number
 *                           example: 30
 *                     error:
 *                       type: object
 *                       nullable: true
 *                     timestamp:
 *                       type: string
 *                       format: date-time
 *       500:
 *         description: Erro interno do servidor
 */
router.get("/", WhatsAppVersionController.getVersionInfo);

/**
 * @swagger
 * /whatsapp-version/refresh:
 *   post:
 *     tags:
 *       - WhatsApp Version
 *     summary: Força a atualização da versão do WhatsApp Web
 *     description: |
 *       Limpa o cache e busca a versão mais recente do WhatsApp Web,
 *       priorizando o WPPConnect e usando Baileys como fallback.
 *     responses:
 *       200:
 *         description: Versão atualizada com sucesso
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Versão do WhatsApp Web atualizada com sucesso"
 *                 data:
 *                   type: object
 *                   properties:
 *                     version:
 *                       type: object
 *                       properties:
 *                         array:
 *                           type: array
 *                           items:
 *                             type: number
 *                           example: [2, 3000, 1024480144]
 *                         formatted:
 *                           type: string
 *                           example: "2.3000.1024480144"
 *                         isLatest:
 *                           type: boolean
 *                           example: true
 *                         source:
 *                           type: string
 *                           enum: [wppconnect, baileys, fallback]
 *                           example: "wppconnect"
 *                     refreshedAt:
 *                       type: string
 *                       format: date-time
 *                     error:
 *                       type: object
 *                       nullable: true
 *       500:
 *         description: Erro interno do servidor
 */
router.post("/refresh", WhatsAppVersionController.refreshVersion);

/**
 * @swagger
 * /whatsapp-version/compare:
 *   post:
 *     tags:
 *       - WhatsApp Version
 *     summary: Compara duas versões do WhatsApp Web
 *     description: |
 *       Compara duas versões do WhatsApp Web e retorna qual é mais recente.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - version1
 *               - version2
 *             properties:
 *               version1:
 *                 type: array
 *                 items:
 *                   type: number
 *                 example: [2, 3000, 1024480144]
 *                 description: Primeira versão no formato [major, minor, patch]
 *               version2:
 *                 type: array
 *                 items:
 *                   type: number
 *                 example: [2, 3000, 1024480000]
 *                 description: Segunda versão no formato [major, minor, patch]
 *     responses:
 *       200:
 *         description: Comparação realizada com sucesso
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     version1:
 *                       type: object
 *                       properties:
 *                         array:
 *                           type: array
 *                           items:
 *                             type: number
 *                         formatted:
 *                           type: string
 *                     version2:
 *                       type: object
 *                       properties:
 *                         array:
 *                           type: array
 *                           items:
 *                             type: number
 *                         formatted:
 *                           type: string
 *                     comparison:
 *                       type: object
 *                       properties:
 *                         numeric:
 *                           type: number
 *                           description: "1 se version1 > version2, -1 se version1 < version2, 0 se iguais"
 *                         result:
 *                           type: string
 *                           example: "version1 é mais recente que version2"
 *       400:
 *         description: Dados de entrada inválidos
 *       500:
 *         description: Erro interno do servidor
 */
router.post("/compare", WhatsAppVersionController.compareVersions);

/**
 * @swagger
 * /whatsapp-version/cache:
 *   get:
 *     tags:
 *       - WhatsApp Version
 *     summary: Obtém estatísticas do cache de versão
 *     description: |
 *       Retorna informações sobre o estado atual do cache de versão,
 *       incluindo se há dados em cache e quando expiram.
 *     responses:
 *       200:
 *         description: Estatísticas do cache obtidas com sucesso
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 data:
 *                   type: object
 *                   properties:
 *                     cache:
 *                       type: object
 *                       properties:
 *                         enabled:
 *                           type: boolean
 *                           example: true
 *                         cached:
 *                           type: boolean
 *                           example: true
 *                         expiresIn:
 *                           type: number
 *                           example: 1800000
 *                         expiresInMinutes:
 *                           type: number
 *                           example: 30
 *                         version:
 *                           type: object
 *                           nullable: true
 *                           properties:
 *                             array:
 *                               type: array
 *                               items:
 *                                 type: number
 *                             formatted:
 *                               type: string
 *                     timestamp:
 *                       type: string
 *                       format: date-time
 *       500:
 *         description: Erro interno do servidor
 */
router.get("/cache", WhatsAppVersionController.getCacheStats);

/**
 * @swagger
 * /whatsapp-version/cache:
 *   delete:
 *     tags:
 *       - WhatsApp Version
 *     summary: Limpa o cache de versão
 *     description: |
 *       Remove todos os dados em cache relacionados à versão do WhatsApp Web.
 *       A próxima consulta buscará uma nova versão.
 *     responses:
 *       200:
 *         description: Cache limpo com sucesso
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Cache de versão limpo com sucesso"
 *                 timestamp:
 *                   type: string
 *                   format: date-time
 *       500:
 *         description: Erro interno do servidor
 */
router.delete("/cache", WhatsAppVersionController.clearCache);

export default router;