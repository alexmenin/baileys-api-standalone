'use strict';

module.exports = {
  up: async (queryInterface, Sequelize) => {
    // Adicionar índice composto para (instanceId, jid, isActive)
    await queryInterface.addIndex('ContactMappings', {
      fields: ['instanceId', 'jid', 'isActive'],
      name: 'idx_contact_mapping_instance_jid_active',
      unique: false
    });

    // Adicionar índice composto para (instanceId, lid, isActive)
    await queryInterface.addIndex('ContactMappings', {
      fields: ['instanceId', 'lid', 'isActive'],
      name: 'idx_contact_mapping_instance_lid_active',
      unique: false
    });

    // Adicionar índice para updatedAt para consultas de mapeamentos recentes
    await queryInterface.addIndex('ContactMappings', {
      fields: ['updatedAt'],
      name: 'idx_contact_mapping_updated_at',
      unique: false
    });

    // Adicionar índice composto para (instanceId, updatedAt) para pré-carregamento
    await queryInterface.addIndex('ContactMappings', {
      fields: ['instanceId', 'updatedAt'],
      name: 'idx_contact_mapping_instance_updated',
      unique: false
    });
  },

  down: async (queryInterface, Sequelize) => {
    // Remover os índices na ordem inversa
    await queryInterface.removeIndex('ContactMappings', 'idx_contact_mapping_instance_updated');
    await queryInterface.removeIndex('ContactMappings', 'idx_contact_mapping_updated_at');
    await queryInterface.removeIndex('ContactMappings', 'idx_contact_mapping_instance_lid_active');
    await queryInterface.removeIndex('ContactMappings', 'idx_contact_mapping_instance_jid_active');
  }
};