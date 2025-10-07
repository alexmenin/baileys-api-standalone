import { Sequelize } from "sequelize-typescript";
import { Dialect } from "sequelize";
import { logger } from "../utils/logger";
import Whatsapp from "../models/Whatsapp";
import ContactMapping from "../models/ContactMapping";

const dbConfig = {
  dialect: (process.env.DB_DIALECT || "postgres") as Dialect,
  host: process.env.DB_HOST || "localhost",
  username: process.env.DB_USER || "codechat",
  password: process.env.DB_PASS || "BlN1qUp7mUSU002wja4L",
  database: process.env.DB_NAME || "codechat",
  port: parseInt(process.env.DB_PORT || "5432", 10),
  logging: process.env.DB_DEBUG === "true" ? (msg: string) => logger.debug(msg) : false,
  define: {
    timestamps: true,
    underscored: false,
    underscoredAll: false
  }
};

const sequelize = new Sequelize(dbConfig);

sequelize.addModels([
  Whatsapp,
  ContactMapping
]);

export default sequelize;