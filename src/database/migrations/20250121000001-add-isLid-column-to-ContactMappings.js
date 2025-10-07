const { QueryInterface, DataTypes } = require("sequelize");

module.exports = {
  up: (queryInterface) => {
    return queryInterface.addColumn("ContactMappings", "isLid", {
      type: DataTypes.BOOLEAN,
      allowNull: true,
      defaultValue: false,
      comment: "Se o contato usa LID (@lid) ou JID tradicional (@s.whatsapp.net)"
    });
  },

  down: (queryInterface) => {
    return queryInterface.removeColumn("ContactMappings", "isLid");
  }
};