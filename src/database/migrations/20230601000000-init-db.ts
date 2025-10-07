import { QueryInterface, DataTypes } from "sequelize";

module.exports = {
  up: async (queryInterface: QueryInterface) => {
    // Criar a tabela SequelizeMeta para controle de migrações
    await queryInterface.createTable("SequelizeMeta", {
      name: {
        type: DataTypes.STRING,
        allowNull: false,
        primaryKey: true
      }
    });
    
    // Criar a tabela Whatsapps
    await queryInterface.createTable("Whatsapps", {
      id: {
        type: DataTypes.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false
      },
      name: {
        type: DataTypes.TEXT,
        allowNull: false,
        unique: true
      },
      session: {
        type: DataTypes.TEXT,
        allowNull: true
      },
      qrcode: {
        type: DataTypes.TEXT,
        allowNull: true
      },
      status: {
        type: DataTypes.STRING,
        allowNull: false,
        defaultValue: "PENDING"
      },
      retries: {
        type: DataTypes.INTEGER,
        allowNull: true,
        defaultValue: 0
      },
      createdAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW
      },
      updatedAt: {
        type: DataTypes.DATE,
        allowNull: false,
        defaultValue: DataTypes.NOW
      }
    });
    
    // Registrar esta migração na SequelizeMeta
    return queryInterface.bulkInsert("SequelizeMeta", [
      {
        name: "20230601000000-init-db.js"
      }
    ]);
  },

  down: async (queryInterface: QueryInterface) => {
    // Desfazer tudo
    await queryInterface.dropTable("Whatsapps");
    await queryInterface.bulkDelete("SequelizeMeta", { name: "20230601000000-init-db.js" });
  }
}; 