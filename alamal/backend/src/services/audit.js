const audit = (db, userId, action, entity, entityId, details = {}) =>
  db.query(
    'INSERT INTO audit_log (user_id, action, entity, entity_id, details) VALUES ($1, $2, $3, $4, $5)',
    [userId, action, entity, entityId, JSON.stringify(details)]
  );

module.exports = { audit };
