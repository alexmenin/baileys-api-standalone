import { Router } from "express";
import GroupController from "../controllers/GroupController";
import { authMiddleware } from "../middleware/authMiddleware";

const groupRoutes = Router();

// Aplicar middleware de autenticação em todas as rotas
groupRoutes.use(authMiddleware);

// Rota para criar um grupo
groupRoutes.post("/create", GroupController.createGroup);

// Rota para gerenciar participantes (adicionar, remover, promover, rebaixar)
groupRoutes.post("/participants", GroupController.updateParticipants);

// Rota para atualizar o nome do grupo
groupRoutes.post("/subject", GroupController.updateGroupSubject);

// Rota para atualizar a descrição do grupo
groupRoutes.post("/description", GroupController.updateGroupDescription);

// Rota para atualizar as configurações do grupo
groupRoutes.post("/settings", GroupController.updateGroupSettings);

// Rota para sair de um grupo
groupRoutes.post("/leave", GroupController.leaveGroup);

// Rota para obter o código de convite de um grupo
groupRoutes.get("/invite/:instanceId/:groupId", GroupController.getInviteCode);

// Rota para revogar e gerar um novo código de convite
groupRoutes.post("/revoke", GroupController.revokeInviteCode);

// Rota para entrar em um grupo via código de convite
groupRoutes.post("/join", GroupController.joinGroup);

// Rota para obter informações de um grupo
groupRoutes.get("/info/:instanceId/:groupId", GroupController.getGroupInfo);

// Rota para obter informações de um grupo pelo código de convite
groupRoutes.get("/info-by-code/:instanceId/:code", GroupController.getGroupInfoByCode);

// Rota para atualizar a foto de perfil do grupo
groupRoutes.post("/profile-pic", GroupController.updateGroupProfilePic);

// Rota para configurar mensagens temporárias
groupRoutes.post("/ephemeral", GroupController.toggleEphemeral);

export default groupRoutes; 