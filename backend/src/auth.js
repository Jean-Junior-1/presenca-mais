const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const PAPEIS_VALIDOS = ['aluno', 'professor'];

function obterJwtSecret() {
  const secret = process.env.JWT_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET precisa estar configurado com pelo menos 32 caracteres.');
  }

  return secret;
}

function gerarToken(user) {
  return jwt.sign(
    {
      id: user.id,
      name: user.name,
      role: user.role
    },
    obterJwtSecret(),
    { expiresIn: '12h' }
  );
}

function requireAuth(req, res, next) {
  const authorization = req.headers.authorization;

  if (!authorization || !authorization.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Token não informado.' });
  }

  const token = authorization.substring(7);

  try {
    req.user = jwt.verify(token, obterJwtSecret());
    return next();
  } catch (error) {
    return res.status(401).json({ error: 'Token inválido ou expirado.' });
  }
}

function registrarRotasAuth(app, pool) {
  app.post('/register', async (req, res) => {
    try {
      const { name, email, password, role, codigoProfessor } = req.body;

      if (!name || !email || !password || !role) {
        return res.status(400).json({ error: 'Preencha todos os campos.' });
      }

      const papel = String(role).toLowerCase();

      if (!PAPEIS_VALIDOS.includes(papel)) {
        return res.status(400).json({ error: 'Tipo de usuário inválido.' });
      }

      if (papel === 'professor') {
        if (
          !process.env.CODIGO_PROFESSOR ||
          codigoProfessor !== process.env.CODIGO_PROFESSOR
        ) {
          return res.status(403).json({ error: 'Código de professor inválido.' });
        }
      }

      if (String(password).length < 6) {
        return res.status(400).json({ error: 'A senha deve ter pelo menos 6 caracteres.' });
      }

      const emailNormalizado = String(email).trim().toLowerCase();

      const existente = await pool.query(
        'SELECT id FROM users WHERE LOWER(email) = $1',
        [emailNormalizado]
      );

      if (existente.rows.length > 0) {
        return res.status(400).json({ error: 'Este email já está cadastrado.' });
      }

      const senhaHash = await bcrypt.hash(password, 10);

      const resultado = await pool.query(
        `INSERT INTO users (name, email, password, role)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, email, role`,
        [String(name).trim(), emailNormalizado, senhaHash, papel]
      );

      return res.status(201).json({
        message: 'Usuário registrado com sucesso!',
        user: resultado.rows[0]
      });
    } catch (error) {
      console.error('Erro no /register:', error);
      return res.status(500).json({ error: 'Erro interno no servidor.' });
    }
  });

  app.post('/login', async (req, res) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: 'Informe email e senha.' });
      }

      const resultado = await pool.query(
        'SELECT * FROM users WHERE LOWER(email) = $1',
        [String(email).trim().toLowerCase()]
      );

      if (resultado.rows.length === 0) {
        return res.status(401).json({ error: 'Credenciais inválidas.' });
      }

      const user = resultado.rows[0];
      const senhaArmazenada = String(user.password || '');
      let senhaValida = false;

      if (senhaArmazenada.startsWith('$2')) {
        senhaValida = await bcrypt.compare(password, senhaArmazenada);
      } else {
        senhaValida = password === senhaArmazenada;

        if (senhaValida) {
          const novoHash = await bcrypt.hash(password, 10);

          await pool.query(
            'UPDATE users SET password = $1 WHERE id = $2',
            [novoHash, user.id]
          );
        }
      }

      if (!senhaValida) {
        return res.status(401).json({ error: 'Credenciais inválidas.' });
      }

      const token = gerarToken(user);

      return res.status(200).json({
        token,
        id: user.id,
        name: user.name,
        role: user.role
      });
    } catch (error) {
      console.error('Erro no /login:', error);
      return res.status(500).json({ error: 'Erro interno no servidor.' });
    }
  });
}

module.exports = {
  requireAuth,
  registrarRotasAuth,
  PAPEIS_VALIDOS
};