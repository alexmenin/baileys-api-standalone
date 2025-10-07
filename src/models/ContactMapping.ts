import {
  Table,
  Column,
  CreatedAt,
  UpdatedAt,
  Model,
  DataType,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  Index,
  Unique
} from "sequelize-typescript";
import { Op } from "sequelize";

@Table({
  tableName: "ContactMappings",
  underscored: false,
  indexes: [
    {
      unique: true,
      fields: ['instanceId', 'jid'],
      where: {
        jid: { [Op.ne]: null }
      }
    },
    {
      unique: true,
      fields: ['instanceId', 'lid'],
      where: {
        lid: { [Op.ne]: null }
      }
    },
    {
      fields: ['instanceId']
    },
    {
      fields: ['jid']
    },
    {
      fields: ['lid']
    }
  ]
})
class ContactMapping extends Model<ContactMapping> {
  @PrimaryKey
  @AutoIncrement
  @Column
  id: number;

  @AllowNull(false)
  @Column(DataType.INTEGER)
  instanceId: number;

  @AllowNull(true)
  @Column(DataType.STRING)
  jid: string; // Telefone no formato 5516997791953@s.whatsapp.net

  @AllowNull(true)
  @Column(DataType.STRING)
  lid: string; // LID no formato 173229033435264@lid

  @Column(DataType.STRING)
  name: string; // Nome do contato

  @Column(DataType.STRING)
  notify: string; // Nome que o contato definiu

  @Column(DataType.STRING)
  verifiedName: string; // Nome verificado

  @Column(DataType.STRING)
  imgUrl: string; // URL da foto de perfil

  @Column(DataType.STRING)
  status: string; // Status do contato

  @Column(DataType.DATE)
  lastSeen: Date; // Última vez que foi visto online

  @Column(DataType.BOOLEAN)
  isActive: boolean; // Se o mapeamento está ativo

  @Column(DataType.BOOLEAN)
  isLid: boolean; // Se o contato usa LID (@lid) ou JID tradicional (@s.whatsapp.net)

  @CreatedAt
  createdAt: Date;

  @UpdatedAt
  updatedAt: Date;

  // Métodos estáticos para facilitar consultas
  static async findByJid(instanceId: number, jid: string): Promise<ContactMapping | null> {
    if (!jid) return null;
    
    return this.findOne({
      where: {
        instanceId,
        jid,
        isActive: true
      }
    });
  }

  static async findByLid(instanceId: number, lid: string): Promise<ContactMapping | null> {
    if (!lid) return null;
    
    return this.findOne({
      where: {
        instanceId,
        lid,
        isActive: true
      }
    });
  }

  static async findByJidOrLid(instanceId: number, identifier: string): Promise<ContactMapping | null> {
    return this.findOne({
      where: {
        instanceId,
        isActive: true,
        [Op.or]: [
          { jid: identifier },
          { lid: identifier }
        ]
      }
    });
  }

  static async upsertMapping(
    instanceId: number,
    jid: string | null,
    lid: string | null,
    contactData: any = {}
  ): Promise<ContactMapping> {
    // Validar que pelo menos um dos identificadores não seja nulo
    if (!jid && !lid) {
      throw new Error('Pelo menos um identificador (JID ou LID) deve ser fornecido');
    }

    // Primeiro verificar se já existe mapeamento com a combinação exata JID+LID
    const whereCondition: any = {
      instanceId,
      isActive: true
    };
    
    if (jid) whereCondition.jid = jid;
    if (lid) whereCondition.lid = lid;
    
    const existingMapping = await this.findOne({
      where: whereCondition
    });

    if (existingMapping) {
      // Mapeamento JID+LID já existe, apenas atualizar informações se necessário
      const isLidContact = false; // Sempre false conforme solicitado
      const updateData: any = {
        name: contactData.name || existingMapping.name,
        notify: contactData.notify || existingMapping.notify,
        verifiedName: contactData.verifiedName || existingMapping.verifiedName,
        imgUrl: contactData.imgUrl || existingMapping.imgUrl,
        status: contactData.status || existingMapping.status,
        lastSeen: new Date(),
        isLid: isLidContact
      };
      
      await existingMapping.update(updateData);
      return existingMapping;
    }

    // Verificar se existe mapeamento apenas por JID (para evitar conflitos)
    if (jid) {
      const jidMapping = await this.findByJid(instanceId, jid);
      if (jidMapping && lid && jidMapping.lid !== lid) {
        // JID já mapeado com LID diferente - não criar novo mapeamento
        return jidMapping;
      }
    }

    // Verificar se existe mapeamento apenas por LID (para evitar conflitos)
    if (lid) {
      const lidMapping = await this.findByLid(instanceId, lid);
      if (lidMapping && jid && lidMapping.jid !== jid) {
        // LID já mapeado com JID diferente - não criar novo mapeamento
        return lidMapping;
      }
    }

    // Determinar se é LID baseado no tipo de identificador
    const isLidContact = false; // Sempre false conforme solicitado
    
    // Criar novo mapeamento se não existe conflito
    const findOrCreateWhere: any = {
      instanceId
    };
    if (jid) findOrCreateWhere.jid = jid;
    if (lid) findOrCreateWhere.lid = lid;
    
    const [mapping, created] = await this.findOrCreate({
      where: findOrCreateWhere,
      defaults: {
        instanceId,
        jid: jid || null,
        lid: lid || null,
        name: contactData.name || null,
        notify: contactData.notify || null,
        verifiedName: contactData.verifiedName || null,
        imgUrl: contactData.imgUrl || null,
        status: contactData.status || null,
        isActive: true,
        isLid: isLidContact
      }
    });

    if (!created) {
      // Atualizar dados existentes
      const isLidContact = false; // Sempre false conforme solicitado
      const updateData: any = {
        name: contactData.name || mapping.name,
        notify: contactData.notify || mapping.notify,
        verifiedName: contactData.verifiedName || mapping.verifiedName,
        imgUrl: contactData.imgUrl || mapping.imgUrl,
        status: contactData.status || mapping.status,
        lastSeen: new Date(),
        isActive: true,
        isLid: isLidContact
      };
      
      await mapping.update(updateData);
    }

    return mapping;
  }

  static async getAllMappings(instanceId: number): Promise<ContactMapping[]> {
    return this.findAll({
      where: {
        instanceId,
        isActive: true
      },
      order: [['updatedAt', 'DESC']]
    });
  }

  static async deactivateMapping(instanceId: number, identifier: string): Promise<boolean> {
    const mapping = await this.findByJidOrLid(instanceId, identifier);
    if (mapping) {
      await mapping.update({ isActive: false });
      return true;
    }
    return false;
  }
}

export default ContactMapping;