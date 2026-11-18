const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
require('dotenv').config();
const { registrarRotasAuth } = require('./src/auth');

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
registrarRotasAuth(app, pool);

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
    res.status(200).json({ token: 'token_jwt_123', id: user.id, name: user.name, role: user.role });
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
// Faltas do aluno por turma (aulas encerradas sem entrada, sem compensação e sem atestado aceito)
app.get('/api/student/:student_id/absences', async (req, res) => {
  try {
    const { student_id } = req.params;
    const r = await pool.query(
      `SELECT sc.class_id,
        (SELECT COUNT(*)::int
           FROM class_sessions cs
          WHERE cs.class_id = sc.class_id
            AND cs.status = 'encerrada'
            AND cs.started_at IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM attendance_records a
               WHERE a.session_id = cs.id
                 AND a.student_id = sc.student_id
                 AND a.entrada_em IS NOT NULL)
            AND NOT EXISTS (
              SELECT 1 FROM attendance_records a
               WHERE a.class_id = sc.class_id
                 AND a.student_id = sc.student_id
                 AND a.status = 'Compensada'
                 AND a.date::date = cs.session_date)
            AND NOT EXISTS (
              SELECT 1 FROM medical_certificates mc
               WHERE mc.class_id = sc.class_id
                 AND mc.student_id = sc.student_id
                 AND mc.status = 'Aceito'
                 AND mc.occurrence_date = cs.session_date)
        ) AS absences
       FROM student_classes sc
       WHERE sc.student_id = $1`,
      [student_id]
    );
    res.status(200).json(r.rows);
  } catch (error) {
    console.error('❌ Erro ao calcular faltas:', error);
    res.status(500).json({ error: 'Erro ao calcular faltas.' });
  }
});
// ==========================================
// 7A. AULA: TABELAS E SESSÕES
// ==========================================
const FUSO = 'America/Belem';
const TOLERANCIA_MIN = 15;
const QR_VALIDADE_SEGUNDOS = 20;

async function migrarAula() {
  try {
    await pool.query(`
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS started_at TIMESTAMP;
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS ended_at TIMESTAMP;
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS content TEXT;
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS manual_code VARCHAR(10);
      ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT 'encerrada';
      ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS session_id INT;
      ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS entrada_em TIMESTAMP;
      ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS saida_em TIMESTAMP;
      ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS minutos_atraso INT;
      ALTER TABLE attendance_records ADD COLUMN IF NOT EXISTS metodo VARCHAR(20);
      CREATE TABLE IF NOT EXISTS qr_tokens (
        token VARCHAR(64) PRIMARY KEY,
        class_id INT NOT NULL,
        expires_at TIMESTAMP NOT NULL
      );
      ALTER TABLE qr_tokens ADD COLUMN IF NOT EXISTS session_id INT;
      ALTER TABLE qr_tokens ADD COLUMN IF NOT EXISTS tipo VARCHAR(10) DEFAULT 'entrada';
    `);
    console.log('Tabelas de aula verificadas.');
  } catch (err) {
    console.error('Erro ao migrar tabelas de aula:', err);
  }
}
migrarAula();

async function sessaoAtivaDaTurma(class_id) {
  const r = await pool.query(
    `SELECT id, class_id, status, manual_code, content,
            TO_CHAR(started_at, 'HH24:MI') AS inicio,
            TO_CHAR(ended_at, 'HH24:MI') AS fim,
            EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE $2) - started_at))::int / 60 AS minutos,
            (SELECT COUNT(*)::int FROM attendance_records a
              WHERE a.session_id = class_sessions.id AND a.entrada_em IS NOT NULL) AS entradas
     FROM class_sessions
     WHERE class_id = $1
       AND session_date = (NOW() AT TIME ZONE $2)::date
       AND status IN ('aberta', 'saida')
     ORDER BY id DESC
     LIMIT 1`,
    [class_id, FUSO]
  );
  return r.rows[0] || null;
}

app.post('/api/classes/:class_id/sessions/start', async (req, res) => {
  try {
    const { class_id } = req.params;
    const turma = await pool.query('SELECT 1 FROM classes WHERE id = $1', [class_id]);
    if (turma.rows.length === 0) {
      return res.status(404).json({ error: 'Turma não encontrada.' });
    }
    const hoje = await pool.query(
      `SELECT status, started_at FROM class_sessions
       WHERE class_id = $1 AND session_date = (NOW() AT TIME ZONE $2)::date`,
      [class_id, FUSO]
    );
    if (hoje.rows.length > 0 && hoje.rows[0].status === 'encerrada' && hoje.rows[0].started_at) {
      return res.status(409).json({ error: 'A aula de hoje já foi encerrada.' });
    }
    const ativa = await sessaoAtivaDaTurma(class_id);
    if (ativa) {
      return res.status(200).json({ session: ativa });
    }
    const codigo = String(require('crypto').randomInt(100000, 1000000));
    await pool.query(
      `INSERT INTO class_sessions (class_id, session_date, started_at, status, manual_code)
       VALUES ($1, (NOW() AT TIME ZONE $2)::date, NOW() AT TIME ZONE $2, 'aberta', $3)
       ON CONFLICT (class_id, session_date) DO UPDATE
         SET started_at = EXCLUDED.started_at,
             status = 'aberta',
             manual_code = EXCLUDED.manual_code,
             ended_at = NULL,
             content = NULL`,
      [class_id, FUSO, codigo]
    );
    const sessao = await sessaoAtivaDaTurma(class_id);
    res.status(201).json({ session: sessao });
  } catch (error) {
    console.error('Erro ao iniciar aula:', error);
    res.status(500).json({ error: 'Erro ao iniciar aula.' });
  }
});

app.get('/api/classes/:class_id/sessions/active', async (req, res) => {
  try {
    const sessao = await sessaoAtivaDaTurma(req.params.class_id);
    res.status(200).json({ session: sessao });
  } catch (error) {
    console.error('Erro ao buscar aula ativa:', error);
    res.status(500).json({ error: 'Erro ao buscar aula.' });
  }
});

app.post('/api/sessions/:session_id/saida', async (req, res) => {
  try {
    const content = String((req.body && req.body.content) || '').trim() || null;
    const r = await pool.query(
      `UPDATE class_sessions
       SET status = 'saida', content = COALESCE($2, content)
       WHERE id = $1 AND status IN ('aberta', 'saida')
       RETURNING id`,
      [req.params.session_id, content]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ error: 'Esta aula não está aberta.' });
    }
    res.status(200).json({ message: 'Chamada de saída iniciada.' });
  } catch (error) {
    console.error('Erro ao iniciar saída:', error);
    res.status(500).json({ error: 'Erro ao iniciar chamada de saída.' });
  }
});

// ==========================================
// FALTAS POR TURMA E ALERTA DE REPROVAÇÃO
// ==========================================
pool.query('ALTER TABLE classes ADD COLUMN IF NOT EXISTS max_faltas INT DEFAULT 5')
  .catch((err) => console.error('Erro ao criar coluna max_faltas:', err));
pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS kind VARCHAR(30)')
  .catch((err) => console.error('Erro ao criar coluna kind:', err));
pool.query('ALTER TABLE notifications ADD COLUMN IF NOT EXISTS class_id INT')
  .catch((err) => console.error('Erro ao criar coluna class_id:', err));

// Alunos da turma com a contagem de faltas e de atrasos
async function alunosDaTurma(class_id) {
  return pool.query(
    `SELECT u.id, u.name, u.email,
       (SELECT COUNT(*)::int
          FROM class_sessions cs
         WHERE cs.class_id = $1
           AND cs.status = 'encerrada'
           AND cs.started_at IS NOT NULL
           AND NOT EXISTS (
             SELECT 1 FROM attendance_records a
              WHERE a.session_id = cs.id AND a.student_id = u.id
                AND a.entrada_em IS NOT NULL)
           AND NOT EXISTS (
             SELECT 1 FROM attendance_records a
              WHERE a.class_id = $1 AND a.student_id = u.id
                AND a.status = 'Compensada'
                AND a.date::date = cs.session_date)
           AND NOT EXISTS (
             SELECT 1 FROM medical_certificates mc
              WHERE mc.class_id = $1 AND mc.student_id = u.id
                AND mc.status = 'Aceito'
                AND mc.occurrence_date = cs.session_date)
       ) AS faltas,
       (SELECT COUNT(*)::int
          FROM attendance_records a
          JOIN class_sessions cs ON cs.id = a.session_id
         WHERE a.student_id = u.id AND cs.class_id = $1
           AND a.status = 'Atrasado'
       ) AS atrasos
     FROM users u
     JOIN student_classes sc ON sc.student_id = u.id
     WHERE sc.class_id = $1 AND u.role = 'aluno'
     ORDER BY u.name`,
    [class_id]
  );
}

// Avisa (uma vez por quantidade de faltas) quem chegou ao limite
async function verificarReprovacao(class_id) {
  try {
    const info = await pool.query(
      'SELECT materia, turma, COALESCE(max_faltas, 5) AS max_faltas FROM classes WHERE id = $1',
      [class_id]
    );
    if (info.rows.length === 0) return;
    const { materia, turma, max_faltas } = info.rows[0];

    const alunos = await alunosDaTurma(class_id);
    for (const a of alunos.rows) {
      if (a.faltas < max_faltas) continue;
      const msg = `Você atingiu o limite de faltas em ${materia} (${turma}): ${a.faltas} de ${max_faltas}. ` +
        'Você está reprovado por falta nesta matéria. Envie uma justificativa para não ser reprovado.';
      await pool.query(
        `INSERT INTO notifications (user_id, certificate_id, message, kind, class_id)
         SELECT $1, NULL, $2, 'reprovacao', $3
         WHERE NOT EXISTS (
           SELECT 1 FROM notifications
            WHERE user_id = $1 AND kind = 'reprovacao'
              AND class_id = $3 AND message = $2)`,
        [a.id, msg, class_id]
      );
    }
  } catch (error) {
    console.error('Erro ao verificar reprovação:', error);
  }
}

// Depois que uma aula é finalizada, confere quem chegou ao limite
app.use('/api/sessions/:session_id/encerrar', (req, res, next) => {
  if (req.method === 'POST') {
    res.on('finish', async () => {
      try {
        if (res.statusCode < 200 || res.statusCode >= 300) return;
        const r = await pool.query(
          'SELECT class_id FROM class_sessions WHERE id = $1',
          [req.params.session_id]
        );
        if (r.rows[0]) await verificarReprovacao(r.rows[0].class_id);
      } catch (error) {
        console.error('Erro após encerrar aula:', error);
      }
    });
  }
  next();
});
app.post('/api/sessions/:session_id/encerrar', async (req, res) => {
  try {
    const content = String((req.body && req.body.content) || '').trim() || null;
    const r = await pool.query(
      `UPDATE class_sessions
       SET status = 'encerrada', ended_at = NOW() AT TIME ZONE $2, content = COALESCE($3, content)
       WHERE id = $1 AND status IN ('aberta', 'saida')
       RETURNING id`,
      [req.params.session_id, FUSO, content]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ error: 'Esta aula já foi encerrada.' });
    }
    res.status(200).json({ message: 'Aula encerrada.' });
  } catch (error) {
    console.error('Erro ao encerrar aula:', error);
    res.status(500).json({ error: 'Erro ao encerrar aula.' });
  }
});
// ==========================================
// 7B. QR, PRESENÇA E RELATÓRIO
// ==========================================
app.post('/api/classes/:class_id/qr-token', async (req, res) => {
  try {
    const sessao = await sessaoAtivaDaTurma(req.params.class_id);
    if (!sessao) {
      return res.status(409).json({ error: 'Inicie a aula antes de gerar o QR Code.' });
    }
    const tipo = sessao.status === 'saida' ? 'saida' : 'entrada';
    const token = require('crypto').randomBytes(16).toString('hex');
    await pool.query('DELETE FROM qr_tokens WHERE expires_at < (NOW() AT TIME ZONE $1)', [FUSO]);
    await pool.query(
      `INSERT INTO qr_tokens (token, class_id, session_id, tipo, expires_at)
       VALUES ($1, $2, $3, $4, (NOW() AT TIME ZONE $5) + INTERVAL '${QR_VALIDADE_SEGUNDOS} seconds')`,
      [token, req.params.class_id, sessao.id, tipo, FUSO]
    );
    res.status(201).json({ token, expires_in: QR_VALIDADE_SEGUNDOS, tipo });
  } catch (error) {
    console.error('Erro ao gerar QR:', error);
    res.status(500).json({ error: 'Erro ao gerar QR Code.' });
  }
});

// ==========================================
// VALIDAÇÃO GPS DAS ÁREAS DE PRESENÇA
// ==========================================
pool.query(`
    ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
  ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
  ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS raio_metros INTEGER DEFAULT 200;
  UPDATE locais_aula
  SET latitude = -1.438850,
      longitude = -48.478720,
      raio_metros = 200
  WHERE nome = 'UNAMA - Alcindo Cacela'
    AND latitude IS NULL;

  INSERT INTO locais_aula (nome, endereco, latitude, longitude, raio_metros)
  SELECT
    'UNAMA - Campus Alcindo Cacela',
    'Av. Alcindo Cacela, 287 - Umarizal, Belém - PA, 66060-902',
    -1.438850, -48.478720, 200
  WHERE NOT EXISTS (
    SELECT 1 FROM locais_aula
    WHERE nome IN ('UNAMA - Alcindo Cacela', 'UNAMA - Campus Alcindo Cacela')
  );
`).catch(err => console.error('Erro ao configurar área GPS:', err));

function distanciaMetros(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = valor => valor * Math.PI / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) *
    Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function verificarPosicao(sessionId, latitude, longitude) {
  const lat = Number(latitude);
  const lon = Number(longitude);

  if (
    latitude == null || longitude == null ||
    !Number.isFinite(lat) || !Number.isFinite(lon) ||
    lat < -90 || lat > 90 || lon < -180 || lon > 180
  ) {
    return { ok: false, motivo: 'Não foi possível obter sua localização GPS. Ative o GPS e tente novamente.' };
  }

  const r = await pool.query(
    `SELECT l.latitude, l.longitude, l.raio_metros, l.nome
     FROM class_sessions cs
     JOIN classes c ON c.id = cs.class_id
     LEFT JOIN locais_aula l ON l.id = COALESCE(cs.local_id, c.local_id)
     WHERE cs.id = $1`,
    [sessionId]
  );

  if (
    r.rows.length === 0 ||
    r.rows[0].latitude == null ||
    r.rows[0].longitude == null
  ) {
    return {
      ok: false,
      motivo: 'O local desta aula não possui coordenadas GPS configuradas. Solicite ao professor que configure o local.'
    };
  }

  const local = r.rows[0];
  const distancia = Math.round(distanciaMetros(
    lat, lon, Number(local.latitude), Number(local.longitude)
  ));
  const raio = Number(local.raio_metros) || 200;

  if (distancia > raio) {
    return {
      ok: false,
      motivo: `Você está fora da área permitida (${local.nome}). Distância: ${distancia} m. Limite: ${raio} m.`
    };
  }

  return { ok: true };
}
app.post('/api/student/check-in', async (req, res) => {
  try {
    const { student_id, token, latitude, longitude } = req.body;
    if (!student_id || !token) {
      return res.status(400).json({ error: 'QR Code inválido.' });
    }
    const qr = await pool.query(
      `SELECT qt.class_id, qt.session_id, qt.tipo, c.materia, c.turma,
              EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE $2) - cs.started_at))::int / 60 AS minutos
       FROM qr_tokens qt
       JOIN classes c ON c.id = qt.class_id
       JOIN class_sessions cs ON cs.id = qt.session_id
       WHERE qt.token = $1 AND qt.expires_at > (NOW() AT TIME ZONE $2)`,
      [token, FUSO]
    );
    if (qr.rows.length === 0) {
      return res.status(400).json({
        error: 'QR Code expirado. Aponte para o código atualizado na tela do professor.',
      });
    }
    const info = qr.rows[0];
    if (!(await isEnrolled(student_id, info.class_id))) {
      return res.status(403).json({ error: 'Você não está matriculado nesta turma.' });
    }

    const gps = await verificarPosicao(info.session_id, req.body.latitude, req.body.longitude);
    if (!gps.ok) {
      return res.status(403).json({ error: gps.motivo });
    }
    if (info.tipo === 'saida') {
      const entrada = await pool.query(
        `SELECT id, saida_em FROM attendance_records
         WHERE student_id = $1 AND session_id = $2 AND entrada_em IS NOT NULL`,
        [student_id, info.session_id]
      );
      if (entrada.rows.length === 0) {
        return res.status(400).json({ error: 'Registre sua entrada antes de registrar a saída.' });
      }
      if (entrada.rows[0].saida_em) {
        return res.status(409).json({ error: 'Sua saída já foi registrada.' });
      }
      await pool.query(
        'UPDATE attendance_records SET saida_em = NOW() AT TIME ZONE $2 WHERE id = $1',
        [entrada.rows[0].id, FUSO]
      );
      return res.status(201).json({ message: 'Saída registrada!', materia: info.materia, turma: info.turma });
    }

    if (Number(info.minutos) > TOLERANCIA_MIN) {
      return res.status(400).json({
        error: `O QR de entrada só vale até ${TOLERANCIA_MIN} min após o início. Peça o código da aula ao professor.`,
      });
    }

    const jaEntrou = await pool.query(
      `SELECT 1 FROM attendance_records
       WHERE student_id = $1 AND session_id = $2 AND entrada_em IS NOT NULL`,
      [student_id, info.session_id]
    );
    if (jaEntrou.rows.length > 0) {
      return res.status(409).json({ error: 'Sua entrada nesta aula já foi registrada.' });
    }

    await pool.query(
      `INSERT INTO attendance_records
         (student_id, class_id, status, date, session_id, entrada_em, minutos_atraso, metodo)
       VALUES ($1, $2, 'Presente', NOW() AT TIME ZONE $3, $4, NOW() AT TIME ZONE $3, 0, 'qr')`,
      [student_id, info.class_id, FUSO, info.session_id]
    );
    res.status(201).json({ message: 'Entrada registrada!', materia: info.materia, turma: info.turma });
  } catch (error) {
    console.error('Erro no check-in:', error);
    res.status(500).json({ error: 'Erro ao registrar presença.' });
  }
});

app.post('/api/student/check-in-manual', async (req, res) => {
  try {
    const { student_id, class_id, codigo, latitude, longitude } = req.body;
    if (!student_id || !class_id || !codigo) {
      return res.status(400).json({ error: 'Informe o código da aula.' });
    }
    const sessao = await sessaoAtivaDaTurma(class_id);
    if (!sessao || sessao.status !== 'aberta') {
      return res.status(400).json({ error: 'Não há aula aberta para esta turma.' });
    }
    const liberacao = await pool.query(
      'SELECT codigo_liberado FROM class_sessions WHERE id = $1',
      [sessao.id]
    );
    const liberado = liberacao.rows[0] && liberacao.rows[0].codigo_liberado === true;
    const minutos = Math.max(0, Number(sessao.minutos) || 0);
    if (!liberado && minutos <= TOLERANCIA_MIN) {
      return res.status(400).json({ error: 'O código ainda não foi liberado pelo professor.' });
    }
    if (String(codigo).trim() !== sessao.manual_code) {
      return res.status(400).json({ error: 'Código incorreto.' });
    }
    if (!(await isEnrolled(student_id, class_id))) {
      return res.status(403).json({ error: 'Você não está matriculado nesta turma.' });
    }
    const gps = await verificarPosicao(sessao.id, req.body.latitude, req.body.longitude);
    if (!gps.ok) {
      return res.status(403).json({ error: gps.motivo });
    }
    const jaEntrou = await pool.query(
      `SELECT 1 FROM attendance_records
       WHERE student_id = $1 AND session_id = $2 AND entrada_em IS NOT NULL`,
      [student_id, sessao.id]
    );
    if (jaEntrou.rows.length > 0) {
      return res.status(409).json({ error: 'Sua entrada nesta aula já foi registrada.' });
    }
    await pool.query(
      `INSERT INTO attendance_records
         (student_id, class_id, status, date, session_id, entrada_em, minutos_atraso, metodo)
       VALUES ($1, $2, 'Atrasado', NOW() AT TIME ZONE $3, $4, NOW() AT TIME ZONE $3, $5, 'codigo')`,
      [student_id, class_id, FUSO, sessao.id, minutos]
    );
    const turma = await pool.query('SELECT materia, turma FROM classes WHERE id = $1', [class_id]);
    res.status(201).json({
      message: `Entrada registrada com ${minutos} min após o início.`,
      materia: turma.rows[0].materia,
      turma: turma.rows[0].turma,
    });
  } catch (error) {
    console.error('Erro no check-in manual:', error);
    res.status(500).json({ error: 'Erro ao registrar entrada.' });
  }
});
app.get('/api/classes/:class_id/sessions/report', async (req, res) => {
  try {
    const sessoes = await pool.query(
      `SELECT id, TO_CHAR(session_date, 'YYYY-MM-DD') AS data, status, content,
              TO_CHAR(started_at, 'HH24:MI') AS inicio,
              TO_CHAR(ended_at, 'HH24:MI') AS fim
       FROM class_sessions
       WHERE class_id = $1 AND started_at IS NOT NULL
       ORDER BY session_date DESC, id DESC`,
      [req.params.class_id]
    );
    const resultado = [];
    for (const s of sessoes.rows) {
      const entradas = await pool.query(
        `SELECT u.name AS aluno, a.status, a.minutos_atraso, a.metodo,
                TO_CHAR(a.entrada_em, 'HH24:MI') AS entrada,
                TO_CHAR(a.saida_em, 'HH24:MI') AS saida
         FROM attendance_records a
         JOIN users u ON u.id = a.student_id
         WHERE a.session_id = $1 AND a.entrada_em IS NOT NULL
         ORDER BY a.entrada_em`,
        [s.id]
      );
      const ausentes = await pool.query(
        `SELECT u.name AS aluno
         FROM student_classes sc
         JOIN users u ON u.id = sc.student_id
         WHERE sc.class_id = $1
           AND sc.student_id NOT IN (
             SELECT student_id FROM attendance_records
             WHERE session_id = $2 AND entrada_em IS NOT NULL
           )
         ORDER BY u.name`,
        [req.params.class_id, s.id]
      );
      resultado.push({ ...s, entradas: entradas.rows, ausentes: ausentes.rows.map((r) => r.aluno) });
    }
    res.status(200).json(resultado);
  } catch (error) {
    console.error('Erro ao gerar relatório:', error);
    res.status(500).json({ error: 'Erro ao gerar relatório.' });
  }
});
// ==========================================
// 7C. ENTRADAS DA AULA (ÚLTIMOS REGISTROS E RELATÓRIO)
// ==========================================
app.get('/api/sessions/:session_id/entradas', async (req, res) => {
  try {
    const limite = Number(req.query.limit) || 0;
    const r = await pool.query(
      `SELECT u.name AS aluno, a.status, a.metodo, a.minutos_atraso,
              TO_CHAR(a.entrada_em, 'HH24:MI') AS entrada,
              TO_CHAR(a.saida_em, 'HH24:MI') AS saida,
              ROUND(EXTRACT(EPOCH FROM (a.entrada_em - cs.started_at)) / 60)::int AS min_apos_inicio,
              CASE WHEN cs.ended_at IS NOT NULL
                   THEN ROUND(EXTRACT(EPOCH FROM (cs.ended_at - a.entrada_em)) / 60)::int
              END AS min_antes_fim
       FROM attendance_records a
       JOIN users u ON u.id = a.student_id
       JOIN class_sessions cs ON cs.id = a.session_id
       WHERE a.session_id = $1 AND a.entrada_em IS NOT NULL
       ORDER BY a.entrada_em DESC`,
      [req.params.session_id]
    );
    const linhas = limite > 0 ? r.rows.slice(0, limite) : r.rows;
    res.status(200).json(linhas);
  } catch (error) {
    console.error('Erro ao buscar entradas:', error);
    res.status(500).json({ error: 'Erro ao buscar entradas.' });
  }
});
// ==========================================
// 7D. CÓDIGO PARA ATRASADOS
// ==========================================
pool.query('ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS codigo_liberado BOOLEAN DEFAULT FALSE')
  .catch((err) => console.error('Erro ao criar coluna codigo_liberado:', err));

// Situação do código: liberado pelo professor ou já passaram 15 min
app.get('/api/sessions/:session_id/codigo', async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT cs.codigo_liberado,
              EXTRACT(EPOCH FROM ((NOW() AT TIME ZONE $2) - cs.started_at))::int / 60 AS minutos
       FROM class_sessions cs
       WHERE cs.id = $1`,
      [req.params.session_id, FUSO]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ error: 'Aula não encontrada.' });
    }
    const liberado = r.rows[0].codigo_liberado === true;
    const minutos = Number(r.rows[0].minutos) || 0;
    res.status(200).json({
      liberado,
      minutos,
      pode_usar: liberado || minutos > TOLERANCIA_MIN,
    });
  } catch (error) {
    console.error('Erro ao consultar código:', error);
    res.status(500).json({ error: 'Erro ao consultar código.' });
  }
});

// Professor: libera o código para atrasados
app.post('/api/sessions/:session_id/liberar-codigo', async (req, res) => {
  try {
    const r = await pool.query(
      `UPDATE class_sessions SET codigo_liberado = TRUE
       WHERE id = $1 AND status IN ('aberta', 'saida')
       RETURNING id`,
      [req.params.session_id]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ error: 'Esta aula não está aberta.' });
    }
    res.status(200).json({ message: 'Código liberado para atrasados.' });
  } catch (error) {
    console.error('Erro ao liberar código:', error);
    res.status(500).json({ error: 'Erro ao liberar código.' });
  }
});

// ==========================================
// PAINEL DA TURMA (PROFESSOR)
// ==========================================
app.get('/api/classes/:class_id/panel', async (req, res) => {
  try {
    const { class_id } = req.params;

    const turma = await pool.query(
      `SELECT id, materia, turma, COALESCE(max_faltas, 5) AS max_faltas
         FROM classes WHERE id = $1`,
      [class_id]
    );
    if (turma.rows.length === 0) {
      return res.status(404).json({ error: 'Turma não encontrada.' });
    }

    const alunos = await alunosDaTurma(class_id);

    const aulas = await pool.query(
      `SELECT cs.id,
              TO_CHAR(COALESCE(cs.session_date, cs.started_at::date), 'DD/MM/YYYY') AS data,
              cs.status, cs.content,
              (SELECT COUNT(*)::int FROM attendance_records a
                WHERE a.session_id = cs.id AND a.entrada_em IS NOT NULL) AS presentes
         FROM class_sessions cs
        WHERE cs.class_id = $1 AND cs.started_at IS NOT NULL
        ORDER BY cs.started_at DESC
        LIMIT 10`,
      [class_id]
    );

    const total = await pool.query(
      `SELECT COUNT(*)::int AS total FROM class_sessions
        WHERE class_id = $1 AND status = 'encerrada' AND started_at IS NOT NULL`,
      [class_id]
    );

    res.status(200).json({
      turma: turma.rows[0],
      aulas_encerradas: total.rows[0].total,
      alunos: alunos.rows,
      aulas: aulas.rows,
    });
  } catch (error) {
    console.error('Erro no painel da turma:', error);
    res.status(500).json({ error: 'Erro ao carregar o painel da turma.' });
  }
});

app.patch('/api/classes/:class_id/max-faltas', async (req, res) => {
  try {
    const limite = Number(req.body && req.body.max_faltas);
    if (!Number.isInteger(limite) || limite < 1 || limite > 99) {
      return res.status(400).json({ error: 'Informe um limite entre 1 e 99 faltas.' });
    }
    const r = await pool.query(
      'UPDATE classes SET max_faltas = $1 WHERE id = $2 RETURNING id',
      [limite, req.params.class_id]
    );
    if (r.rows.length === 0) {
      return res.status(404).json({ error: 'Turma não encontrada.' });
    }
    await verificarReprovacao(req.params.class_id);
    res.status(200).json({ message: 'Limite de faltas atualizado.', max_faltas: limite });
  } catch (error) {
    console.error('Erro ao salvar limite de faltas:', error);
    res.status(500).json({ error: 'Erro ao salvar o limite.' });
  }
});

// ==========================================
// 8. LOCAIS DA CHAMADA
// ==========================================
pool.query(`
  CREATE TABLE IF NOT EXISTS locais_aula (
    id SERIAL PRIMARY KEY,
    nome VARCHAR(150) NOT NULL,
    endereco VARCHAR(255)
  );
  ALTER TABLE class_sessions ADD COLUMN IF NOT EXISTS local_id INT;
  INSERT INTO locais_aula (nome, endereco)
  SELECT 'UNAMA - Alcindo Cacela', 'Av. Alcindo Cacela, 287 - Umarizal, Belém - PA, 66060-902'
  WHERE NOT EXISTS (SELECT 1 FROM locais_aula WHERE nome = 'UNAMA - Alcindo Cacela');
`).catch((err) => console.error('Erro ao criar locais:', err));

app.get('/api/locais', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, nome, endereco FROM locais_aula ORDER BY nome');
    res.status(200).json(r.rows);
  } catch (error) {
    console.error('Erro ao listar locais:', error);
    res.status(500).json({ error: 'Erro ao listar locais.' });
  }
});

app.post('/api/locais', async (req, res) => {
  try {
    const nome = String((req.body && req.body.nome) || '').trim();
    const endereco = String((req.body && req.body.endereco) || '').trim() || null;
    if (!nome) {
      return res.status(400).json({ error: 'Informe o nome do local.' });
    }
    const r = await pool.query(
      'INSERT INTO locais_aula (nome, endereco) VALUES ($1, $2) RETURNING id, nome, endereco',
      [nome, endereco]
    );
    res.status(201).json(r.rows[0]);
  } catch (error) {
    console.error('Erro ao criar local:', error);
    res.status(500).json({ error: 'Erro ao criar local.' });
  }
});

app.post('/api/sessions/:session_id/local', async (req, res) => {
  try {
    const localId = Number(req.body && req.body.local_id);
    if (!localId) {
      return res.status(400).json({ error: 'Escolha um local.' });
    }
    const r = await pool.query(
      `UPDATE class_sessions SET local_id = $2
       WHERE id = $1 AND status IN ('aberta', 'saida')
       RETURNING id`,
      [req.params.session_id, localId]
    );
    if (r.rows.length === 0) {
      return res.status(400).json({ error: 'Esta aula não está aberta.' });
    }
    res.status(200).json({ message: 'Local atualizado.' });
  } catch (error) {
    console.error('Erro ao definir local:', error);
    res.status(500).json({ error: 'Erro ao definir local.' });
  }
});
// ==========================================
// 9. LOCAL DA TURMA E SAÍDA PENDENTE
// ==========================================
pool.query(`
  ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION;
  ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
  ALTER TABLE locais_aula ADD COLUMN IF NOT EXISTS raio_metros INTEGER DEFAULT 200;
  ALTER TABLE classes ADD COLUMN IF NOT EXISTS local_id INT;
`).catch((err) => console.error('Erro ao criar colunas de local:', err));

// Professor: define o local padrão da turma
app.post('/api/classes/:class_id/local-da-turma', async (req, res) => {
  try {
    const localId = Number(req.body && req.body.local_id);
    if (!localId) {
      return res.status(400).json({ error: 'Escolha um local.' });
    }
    await pool.query('UPDATE classes SET local_id = $2 WHERE id = $1', [req.params.class_id, localId]);
    res.status(200).json({ message: 'Local da turma atualizado.' });
  } catch (error) {
    console.error('Erro ao definir local da turma:', error);
    res.status(500).json({ error: 'Erro ao definir local da turma.' });
  }
});

// Professor: cria ou atualiza o local com coordenadas
app.post('/api/locais/coordenadas', async (req, res) => {
  try {
    const { nome, endereco, latitude, longitude } = req.body || {};
    if (!nome || latitude == null || longitude == null) {
      return res.status(400).json({ error: 'Informe nome e coordenadas do local.' });
    }
    const r = await pool.query(
      `INSERT INTO locais_aula (nome, endereco, latitude, longitude)
       VALUES ($1, $2, $3, $4)
       RETURNING id, nome, endereco, latitude, longitude`,
      [String(nome).trim(), endereco || null, Number(latitude), Number(longitude)]
    );
    res.status(201).json(r.rows[0]);
  } catch (error) {
    console.error('Erro ao salvar local com coordenadas:', error);
    res.status(500).json({ error: 'Erro ao salvar local.' });
  }
});

// Saídas pendentes: alunos com entrada que não registraram saída após o encerramento
app.get('/api/classes/:class_id/saidas-pendentes', async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT u.name AS aluno, a.session_id,
              TO_CHAR(cs.session_date, 'YYYY-MM-DD') AS data
       FROM attendance_records a
       JOIN class_sessions cs ON cs.id = a.session_id
       JOIN users u ON u.id = a.student_id
       WHERE cs.class_id = $1
         AND cs.status = 'encerrada'
         AND a.entrada_em IS NOT NULL
         AND a.saida_em IS NULL
       ORDER BY cs.session_date DESC, u.name`,
      [req.params.class_id]
    );
    res.status(200).json(r.rows);
  } catch (error) {
    console.error('Erro ao listar saídas pendentes:', error);
    res.status(500).json({ error: 'Erro ao listar saídas pendentes.' });
  }
});
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`🚀 Servidor rodando na porta ${PORT}`);
});