const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();

app.use(cors());
app.use(express.json({ limit: '10mb' }));

app.use((req, res, next) => {
  console.log(`---> [PEDIDO RECEBIDO] Método: ${req.method} | Rota: ${req.url}`);
  next();
});

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ALLOWED_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'];
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const CERT_STATUSES = ['Pendente', 'Aceito', 'Recusado'];

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// ==========================================
// 1. CRIAÇÃO DAS TABELAS
// ==========================================
async function initDB() {
  try {
    await pool.query('SELECT NOW()');
    console.log('✅ Banco de dados PostgreSQL (Neon) conectado com sucesso.');

    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(100) UNIQUE NOT NULL,
        password VARCHAR(100) NOT NULL,
        role VARCHAR(20) NOT NULL
      );

      CREATE TABLE IF NOT EXISTS classes (
        id SERIAL PRIMARY KEY,
        materia VARCHAR(100) NOT NULL,
        turma VARCHAR(100) NOT NULL
      );

      CREATE TABLE IF NOT EXISTS student_classes (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL,
        class_id INT NOT NULL,
        enrolled_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(student_id, class_id)
      );

      CREATE TABLE IF NOT EXISTS attendance_records (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL,
        class_id INT NOT NULL,
        status VARCHAR(20) NOT NULL,
        date TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS medical_certificates (
        id SERIAL PRIMARY KEY,
        student_id INT NOT NULL,
        class_id INT NOT NULL,
        reason TEXT NOT NULL,
        status VARCHAR(50) DEFAULT 'Pendente',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS class_sessions (
        id SERIAL PRIMARY KEY,
        class_id INT NOT NULL,
        session_date DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(class_id, session_date)
      );

      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS occurrence_date DATE;
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS file_name VARCHAR(255);
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS file_type VARCHAR(100);
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS file_data TEXT;
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS parent_id INT;
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS teacher_feedback TEXT;
      ALTER TABLE medical_certificates ADD COLUMN IF NOT EXISTS decided_at TIMESTAMP;

      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        certificate_id INT,
        message TEXT NOT NULL,
        is_read BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    console.log('✅ Todas as tabelas foram verificadas e criadas com sucesso no Neon.');
  } catch (err) {
    console.error('❌ Erro ao configurar o banco Neon:', err);
  }
}

initDB();

// ==========================================
// 2. FUNÇÕES AUXILIARES
// ==========================================
async function isValidOccurrenceDate(class_id, occurrence_date) {
  const result = await pool.query(
    `SELECT 1
     FROM class_sessions cs
     JOIN classes c ON c.id = cs.class_id
     WHERE c.materia = (SELECT materia FROM classes WHERE id = $1)
       AND cs.session_date = $2::date
     LIMIT 1`,
    [class_id, occurrence_date]
  );
  return result.rows.length > 0;
}

async function isEnrolled(student_id, class_id) {
  const result = await pool.query(
    'SELECT 1 FROM student_classes WHERE student_id = $1 AND class_id = $2',
    [student_id, class_id]
  );
  return result.rows.length > 0;
}

// "2026-11-03" -> "03/11/2026"
function formatarDataBR(isoDate) {
  const [ano, mes, dia] = String(isoDate).split('-');
  return `${dia}/${mes}/${ano}`;
}

// ==========================================
// 3. AUTENTICAÇÃO
// ==========================================
app.post('/register', async (req, res) => {
  try {
    const { name, email, password, role } = req.body;
    const userExists = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userExists.rows.length > 0) {
      return res.status(400).json({ error: 'Este email já está registado.' });
    }
    const newUser = await pool.query(
      'INSERT INTO users (name, email, password, role) VALUES ($1, $2, $3, $4) RETURNING id, name, email, role',
      [name, email, password, role]
    );
    res.status(201).json({ message: 'Utilizador registado com sucesso!', user: newUser.rows[0] });
  } catch (error) {
    console.error('❌ Erro no /register:', error);
    res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

app.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const userResult = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userResult.rows.length === 0 || userResult.rows[0].password !== password) {
      return res.status(401).json({ error: 'Credenciais inválidas.' });
    }
    const user = userResult.rows[0];
    res.status(200).json({ token: 'token_jwt_123', name: user.name, role: user.role });
  } catch (error) {
    console.error('❌ Erro no /login:', error);
    res.status(500).json({ error: 'Erro interno no servidor.' });
  }
});

// ==========================================
// 4. TURMAS E AULAS (PROFESSOR)
// ==========================================
app.post('/api/classes', async (req, res) => {
  try {
    const { materia, turma } = req.body;
    if (!materia || !turma) {
      return res.status(400).json({ error: 'Matéria e turma são obrigatórias.' });
    }
    const newClass = await pool.query(
      'INSERT INTO classes (materia, turma) VALUES ($1, $2) RETURNING *',
      [materia, turma]
    );
    res.status(201).json(newClass.rows[0]);
  } catch (error) {
    console.error('❌ Erro ao criar turma:', error);
    res.status(500).json({ error: 'Erro interno ao criar turma.' });
  }
});

app.get('/api/classes', async (req, res) => {
  try {
    const allClasses = await pool.query('SELECT * FROM classes ORDER BY id DESC');
    res.status(200).json(allClasses.rows);
  } catch (error) {
    console.error('❌ Erro ao buscar turmas:', error);
    res.status(500).json({ error: 'Erro interno ao buscar turmas.' });
  }
});

app.get('/api/classes/:class_id/students', async (req, res) => {
  try {
    const { class_id } = req.params;
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, st.enrolled_at
       FROM users u
       JOIN student_classes st ON u.id = st.student_id
       WHERE st.class_id = $1 AND u.role = 'aluno'`,
      [class_id]
    );
    res.status(200).json(result.rows);
  } catch (error) {
    console.error('❌ Erro ao buscar alunos da turma:', error);
    res.status(500).json({ error: 'Erro interno ao buscar alunos.' });
  }
});

app.post('/api/classes/:class_id/sessions', async (req, res) => {
  try {
    const { class_id } = req.params;
    const requested = req.body && req.body.session_date;
    const session_date = requested && DATE_REGEX.test(requested) ? requested : null;

    const result = await pool.query(
      `INSERT INTO class_sessions (class_id, session_date)
       VALUES ($1, COALESCE($2::date, CURRENT_DATE))
       ON CONFLICT (class_id, session_date) DO NOTHING
       RETURNING id, class_id, TO_CHAR(session_date, 'YYYY-MM-DD') AS session_date`,
      [class_id, session_date]
    );
    res.status(201).json({ message: 'Aula registrada.', session: result.rows[0] || null });
  } catch (error) {
    console.error('❌ Erro ao registrar aula:', error);
    res.status(500).json({ error: 'Erro ao registrar aula.' });
  }
});

// NOVO: lista justificativas de todas as turmas, filtradas por status
app.get('/api/teacher/certificates', async (req, res) => {
  try {
    const status = CERT_STATUSES.includes(req.query.status) ? req.query.status : 'Pendente';
    const result = await pool.query(
      `SELECT mc.id, mc.student_id, mc.class_id, mc.reason, mc.status,
              mc.file_name, mc.file_type, mc.teacher_feedback, mc.parent_id,
              TO_CHAR(mc.occurrence_date, 'YYYY-MM-DD') AS occurrence_date,
              mc.created_at, mc.decided_at,
              u.name AS student_name, c.materia, c.turma
       FROM medical_certificates mc
       JOIN users u ON u.id = mc.student_id
       JOIN classes c ON c.id = mc.class_id
       WHERE mc.status = $1
       ORDER BY mc.created_at ASC`,
      [status]
    );
    res.status(200).json(result.rows);
  } catch (error) {
    console.error('❌ Erro ao listar justificativas:', error);
    res.status(500).json({ error: 'Erro ao listar justificativas.' });
  }
});

// NOVO: quantidade de justificativas pendentes (para o aviso no topo)
app.get('/api/teacher/certificates/pending-count', async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT COUNT(*)::int AS count FROM medical_certificates WHERE status = 'Pendente'"
    );
    res.status(200).json({ count: result.rows[0].count });
  } catch (error) {
    console.error('❌ Erro ao contar pendências:', error);
    res.status(500).json({ error: 'Erro ao contar pendências.' });
  }
});

// NOVO: devolve o PDF/imagem em base64 para o app baixar
app.get('/api/certificates/:id/file', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT file_name, file_type, file_data FROM medical_certificates WHERE id = $1',
      [req.params.id]
    );
    if (result.rows.length === 0 || !result.rows[0].file_data) {
      return res.status(404).json({ error: 'Arquivo não encontrado.' });
    }
    res.status(200).json(result.rows[0]);
  } catch (error) {
    console.error('❌ Erro ao buscar arquivo:', error);
    res.status(500).json({ error: 'Erro ao buscar arquivo.' });
  }
});

// NOVO: aceitar (compensa a falta) ou recusar (com orientação do professor)
app.patch('/api/certificates/:id/decision', async (req, res) => {
  try {
    const { id } = req.params;
    const { decision, feedback } = req.body;

    if (!['Aceito', 'Recusado'].includes(decision)) {
      return res.status(400).json({ error: 'Decisão inválida.' });
    }
    if (decision === 'Recusado' && (!feedback || feedback.trim().length < 10)) {
      return res.status(400).json({ error: 'Escreva uma orientação com pelo menos 10 caracteres.' });
    }

    const found = await pool.query(
      `SELECT mc.id, mc.student_id, mc.class_id, mc.status,
              TO_CHAR(mc.occurrence_date, 'YYYY-MM-DD') AS occurrence_date,
              c.materia, c.turma
       FROM medical_certificates mc
       JOIN classes c ON c.id = mc.class_id
       WHERE mc.id = $1`,
      [id]
    );
    if (found.rows.length === 0) {
      return res.status(404).json({ error: 'Justificativa não encontrada.' });
    }
    const cert = found.rows[0];
    if (cert.status !== 'Pendente') {
      return res.status(400).json({ error: 'Esta justificativa já foi analisada.' });
    }

    await pool.query(
      'UPDATE medical_certificates SET status = $1, teacher_feedback = $2, decided_at = NOW() WHERE id = $3',
      [decision, decision === 'Recusado' ? feedback.trim() : null, id]
    );

    const data = formatarDataBR(cert.occurrence_date);
    let message;

    if (decision === 'Aceito') {
      // Compensa a falta: grava presença no dia do ocorrido, se ainda não existir
      await pool.query(
        `INSERT INTO attendance_records (student_id, class_id, status, date)
         SELECT $1, $2, 'Compensada', $3::date
         WHERE NOT EXISTS (
           SELECT 1 FROM attendance_records
           WHERE student_id = $1 AND class_id = $2 AND date::date = $3::date
         )`,
        [cert.student_id, cert.class_id, cert.occurrence_date]
      );
      message = `Sua justificativa de ${cert.materia} (${cert.turma}) do dia ${data} foi aceita. A falta foi compensada.`;
    } else {
      const texto = feedback.trim();
      const previa = texto.length > 120 ? texto.slice(0, 120) + '…' : texto;
      message = `Sua justificativa de ${cert.materia} (${cert.turma}) do dia ${data} foi negada. Orientação do professor: "${previa}"`;
    }

    await pool.query(
      'INSERT INTO notifications (user_id, certificate_id, message) VALUES ($1, $2, $3)',
      [cert.student_id, id, message]
    );

    res.status(200).json({ message: 'Decisão registrada.' });
  } catch (error) {
    console.error('❌ Erro ao decidir justificativa:', error);
    res.status(500).json({ error: 'Erro ao registrar decisão.' });
  }
});

// ==========================================
// 5. ALUNO (MATRÍCULAS, PRESENÇA, ATESTADOS E NOTIFICAÇÕES)
// ==========================================
app.post('/api/student/enroll', async (req, res) => {
  try {
    const { student_id, class_id } = req.body;
    const check = await pool.query(
      'SELECT * FROM student_classes WHERE student_id = $1 AND class_id = $2',
      [student_id, class_id]
    );
    if (check.rows.length > 0) {
      return res.status(400).json({ error: 'Já está matriculado nesta turma.' });
    }
    const enrollment = await pool.query(
      'INSERT INTO student_classes (student_id, class_id) VALUES ($1, $2) RETURNING *',
      [student_id, class_id]
    );
    res.status(201).json({ message: 'Matrícula efetuada!', enrollment: enrollment.rows[0] });
  } catch (error) {
    console.error('❌ Erro ao matricular:', error);
    res.status(500).json({ error: 'Erro ao matricular.' });
  }
});

app.post('/api/student/attendance', async (req, res) => {
  try {
    const { student_id, class_id } = req.body;
    const result = await pool.query(
      'INSERT INTO attendance_records (student_id, class_id, status) VALUES ($1, $2, $3) RETURNING *',
      [student_id, class_id, 'Presente']
    );
    res.status(201).json({ message: 'Presença marcada com sucesso!', record: result.rows[0] });
  } catch (error) {
    console.error('❌ Erro ao marcar presença:', error);
    res.status(500).json({ error: 'Erro ao marcar presença.' });
  }
});

app.get('/api/student/class-dates', async (req, res) => {
  try {
    const { student_id, class_id } = req.query;
    if (!student_id || !class_id) {
      return res.status(400).json({ error: 'student_id e class_id são obrigatórios.' });
    }
    if (!(await isEnrolled(student_id, class_id))) {
      return res.status(403).json({ error: 'Aluno não matriculado nesta turma.' });
    }
    const result = await pool.query(
      `SELECT DISTINCT TO_CHAR(cs.session_date, 'YYYY-MM-DD') AS session_date
       FROM class_sessions cs
       JOIN classes c ON c.id = cs.class_id
       WHERE c.materia = (SELECT materia FROM classes WHERE id = $1)
       ORDER BY session_date DESC`,
      [class_id]
    );
    res.status(200).json(result.rows);
  } catch (error) {
    console.error('❌ Erro ao buscar datas de aula:', error);
    res.status(500).json({ error: 'Erro ao buscar datas de aula.' });
  }
});


// Enviar atestado ou reenviar justificativa recusada
app.post('/api/student/certificate', async (req, res) => {
  try {
    const {
      student_id,
      class_id,
      reason,
      occurrence_date,
      session_date,
      file_name,
      file_type,
      file_data,
      parent_id
    } = req.body;

    // Aceita os dois nomes utilizados para representar a data.
    const dataOcorrido = occurrence_date || session_date;

    // Verificar os campos obrigatórios.
    if (!student_id || !class_id || !reason || !reason.trim()) {
      return res.status(400).json({
        error: 'O motivo e a turma são obrigatórios.'
      });
    }

    // Verificar se a data foi informada e está no formato correto.
    if (!dataOcorrido || !DATE_REGEX.test(dataOcorrido)) {
      return res.status(400).json({
        error: 'A data do ocorrido é inválida. Verifique a data selecionada.'
      });
    }

    // Verificar o arquivo anexado.
    if (
      !file_name ||
      !file_data ||
      typeof file_data !== 'string' ||
      !ALLOWED_FILE_TYPES.includes(file_type)
    ) {
      return res.status(400).json({
        error: 'Anexe um arquivo PDF, JPG ou PNG.'
      });
    }

    // Verificar o tamanho do arquivo.
    if (Buffer.byteLength(file_data, 'base64') > MAX_FILE_BYTES) {
      return res.status(400).json({
        error: 'O arquivo deve ter no máximo 5 MB.'
      });
    }

    // Verificar se o aluno está matriculado na turma.
    if (!(await isEnrolled(student_id, class_id))) {
      return res.status(403).json({
        error: 'O aluno não está matriculado nesta turma.'
      });
    }

    // Verificar se existe aula registrada na data informada.
    if (!(await isValidOccurrenceDate(class_id, dataOcorrido))) {
      return res.status(400).json({
        error: 'Não existe aula registrada desta disciplina na data selecionada.'
      });
    }

    // Identificar a justificativa original, caso seja um reenvio.
    let identificadorOriginal = null;

    if (parent_id) {
      const justificativaOriginal = await pool.query(
        `SELECT id, student_id, status
         FROM medical_certificates
         WHERE id = $1`,
        [parent_id]
      );

      if (
        justificativaOriginal.rows.length === 0 ||
        Number(justificativaOriginal.rows[0].student_id) !== Number(student_id) ||
        justificativaOriginal.rows[0].status !== 'Recusado'
      ) {
        return res.status(400).json({
          error: 'Esta justificativa não pode ser reenviada.'
        });
      }

      // Impedir mais de um reenvio da mesma justificativa.
      const reenvioExistente = await pool.query(
        'SELECT 1 FROM medical_certificates WHERE parent_id = $1',
        [parent_id]
      );

      if (reenvioExistente.rows.length > 0) {
        return res.status(400).json({
          error: 'Esta justificativa já foi reenviada.'
        });
      }

      identificadorOriginal = justificativaOriginal.rows[0].id;
    }

    // Salvar o atestado ou a nova justificativa no banco de dados.
    const novoAtestado = await pool.query(
      `INSERT INTO medical_certificates
         (student_id, class_id, reason, occurrence_date, file_name, file_type, file_data, parent_id)
       VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8)
       RETURNING id, student_id, class_id, reason, status,
                 TO_CHAR(occurrence_date, 'YYYY-MM-DD') AS occurrence_date,
                 file_name, created_at`,
      [
        student_id,
        class_id,
        reason.trim(),
        dataOcorrido,
        file_name,
        file_type,
        file_data,
        identificadorOriginal
      ]
    );

    return res.status(201).json({
      message: identificadorOriginal
        ? 'Justificativa reenviada com sucesso!'
        : 'Atestado enviado com sucesso!',
      certificate: novoAtestado.rows[0]
    });

  } catch (error) {
    console.error('Erro ao enviar atestado:', error);

    return res.status(500).json({
      error: 'Ocorreu um erro ao enviar o atestado. Tente novamente.'
    });
  }
});


// NOVO: notificações do aluno, com a justificativa associada
app.get('/api/student/:student_id/notifications', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT n.id, n.message, n.is_read, n.created_at, n.certificate_id,
              mc.status AS certificate_status, mc.reason, mc.teacher_feedback,
              mc.class_id, TO_CHAR(mc.occurrence_date, 'YYYY-MM-DD') AS occurrence_date,
              c.materia, c.turma,
              (mc.status = 'Recusado' AND NOT EXISTS (
                 SELECT 1 FROM medical_certificates x WHERE x.parent_id = mc.id
               )) AS can_resubmit
       FROM notifications n
       LEFT JOIN medical_certificates mc ON mc.id = n.certificate_id
       LEFT JOIN classes c ON c.id = mc.class_id
       WHERE n.user_id = $1
       ORDER BY n.created_at DESC
       LIMIT 50`,
      [req.params.student_id]
    );
    res.status(200).json(result.rows);
  } catch (error) {
    console.error('❌ Erro ao buscar notificações:', error);
    res.status(500).json({ error: 'Erro ao buscar notificações.' });
  }
});

// NOVO: marca notificação como lida
app.patch('/api/notifications/:id/read', async (req, res) => {
  try {
    await pool.query('UPDATE notifications SET is_read = TRUE WHERE id = $1', [req.params.id]);
    res.status(200).json({ message: 'Notificação marcada como lida.' });
  } catch (error) {
    console.error('❌ Erro ao marcar notificação:', error);
    res.status(500).json({ error: 'Erro ao atualizar notificação.' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor rodando na porta ${PORT}`);
});