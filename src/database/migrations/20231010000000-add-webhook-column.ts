import { QueryInterface, DataTypes } from "sequelize";

module.exports = {
  up: async (queryInterface: QueryInterface) => {
    return queryInterface.sequelize.transaction(async (transaction) => {
      // Adicionar a coluna webhook à tabela Whatsapps
      await queryInterface.addColumn(
        "Whatsapps",
        "webhookConfig",
        {
          type: DataTypes.TEXT,
          allowNull: true,
          comment: "Configuração do webhook em formato JSON (url e eventos)"
        },
        { transaction }
      );

      // Registrar esta migração
      await queryInterface.bulkInsert(
        "SequelizeMeta",
        [
          {
            name: "20231010000000-add-webhook-column.js"
          }
        ],
        { transaction }
      );
    });
  },

  down: async (queryInterface: QueryInterface) => {
    return queryInterface.sequelize.transaction(async (transaction) => {
      // Remover a coluna webhook da tabela Whatsapps
      await queryInterface.removeColumn("Whatsapps", "webhookConfig", { transaction });
      
      // Remover o registro desta migração
      await queryInterface.bulkDelete(
        "SequelizeMeta",
        { name: "20231010000000-add-webhook-column.js" },
        { transaction }
      );
    });
  }
}; 