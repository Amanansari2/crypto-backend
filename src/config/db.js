const { Sequelize } = require("sequelize");
const env = require("./env");
// console.log("[DB DEBUG]", {
//   host: env.db.host,
//   port: env.db.port,
//   database: env.db.name,
//   username: env.db.user,
//   passwordLoaded: Boolean(env.db.password),
//   passwordLength: env.db.password?.length,
//   nodeEnv: env.nodeEnv,
// });
const sequelize = new Sequelize(
  env.db.name, env.db.user, env.db.password, {
  host: env.db.host,
  port: env.db.port,
  dialect: "mysql",
  logging: false,
    pool: {
      max: 10,
      min: 0,
      acquire: 30000,
      idle: 10000,
    },

    retry: {
      max: 2,
    },
});
// console.log(env.db);

module.exports = sequelize;
