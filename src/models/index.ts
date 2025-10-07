import { Sequelize } from "sequelize-typescript";
import config from "../database";

// Importar e exportar todos os modelos
import WhatsappModel from "./Whatsapp";
import ContactMappingModel from "./ContactMapping";

// Exportar como um namespace
export const Whatsapp = WhatsappModel;
export const ContactMapping = ContactMappingModel;

// Exportar modelos como um objeto
export default {
  Whatsapp: WhatsappModel,
  ContactMapping: ContactMappingModel
};