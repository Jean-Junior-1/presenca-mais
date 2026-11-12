import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/constants/api_config.dart';

class GenerateQrcodeScreen extends StatefulWidget {
  const GenerateQrcodeScreen({super.key});

  @override
  State<GenerateQrcodeScreen> createState() => _GenerateQrcodeScreenState();
}

class _GenerateQrcodeScreenState extends State<GenerateQrcodeScreen> {
  List<Map<String, dynamic>> _turmas = [];
  int? _turmaSelecionada;

  int? _sessionId;
  String? _codigoManual;
  String? _token;
  String? _tipo;
  List<Map<String, dynamic>> _registros = [];
  final TextEditingController _conteudo = TextEditingController();

  bool _codigoLiberado = false;
  bool _codigoPodeUsar = false;
  bool _mostrarAtrasados = false;
  bool _mostrarCodigo = false;

  bool _carregandoTurmas = true;
  bool _ocupado = false;
  bool _aulaAtiva = false;
  bool _emSaida = false;
  String? _mensagemErro;

  Timer? _timer;
  int _ticks = 0;

  @override
  void initState() {
    super.initState();
    _buscarTurmas();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _conteudo.dispose();
    super.dispose();
  }

  void _mensagem(String texto, {bool erro = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(texto),
        backgroundColor: erro ? Colors.red : Colors.green,
      ),
    );
  }

  String _erroDe(Object e) {
    if (e is FormatException) {
      return 'Servidor indisponível. Tente em instantes.';
    }
    return e.toString().replaceFirst('Exception: ', '');
  }

  String _nomeTurma(Map<String, dynamic> t) {
    return '${t['materia'] ?? 'Disciplina'} - ${t['turma'] ?? 'Turma'}';
  }

  Future<Map<String, dynamic>> _post(String caminho,
      {Map<String, dynamic>? corpo}) async {
    final r = await http.post(
      Uri.parse('$apiBaseUrl$caminho'),
      headers: {'Content-Type': 'application/json'},
      body: corpo == null ? null : jsonEncode(corpo),
    );
    final dados = jsonDecode(r.body) as Map<String, dynamic>;
    if (r.statusCode >= 400) {
      throw Exception(dados['error']?.toString() ?? 'Erro no servidor.');
    }
    return dados;
  }

  Future<bool> _perguntar(
    String texto, {
    required String cancelar,
    required String confirmar,
  }) async {
    final r = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        content: Text(texto),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(cancelar),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(confirmar),
          ),
        ],
      ),
    );
    return r ?? false;
  }

  Future<void> _buscarTurmas() async {
    setState(() => _carregandoTurmas = true);
    try {
      final r = await http.get(Uri.parse('$apiBaseUrl/classes'));
      if (r.statusCode != 200) throw Exception('Erro ao carregar turmas.');
      final lista = (jsonDecode(r.body) as List)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      if (!mounted) return;
      setState(() {
        _turmas = lista;
        _carregandoTurmas = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() {
        _carregandoTurmas = false;
        _mensagemErro = 'Não foi possível carregar as turmas.';
      });
    }
  }

  Future<void> _selecionarTurma(int id) async {
    setState(() {
      _turmaSelecionada = id;
      _mensagemErro = null;
    });
    try {
      final r = await http.get(
        Uri.parse('$apiBaseUrl/classes/$id/sessions/active'),
      );
      if (!mounted || r.statusCode != 200) return;
      final sessao = (jsonDecode(r.body) as Map)['session'];
      if (sessao != null) {
        _aplicarSessao(Map<String, dynamic>.from(sessao as Map));
        _iniciarCiclo();
      }
    } catch (_) {}
  }

  void _aplicarSessao(Map<String, dynamic> s) {
    setState(() {
      _sessionId = int.tryParse(s['id'].toString());
      _codigoManual = s['manual_code']?.toString();
      _emSaida = s['status'] == 'saida';
      _aulaAtiva = true;
      if (_conteudo.text.isEmpty) {
        _conteudo.text = s['content']?.toString() ?? '';
      }
    });
  }

  Future<void> _iniciarAula() async {
    final id = _turmaSelecionada;
    if (id == null) return;
    setState(() {
      _ocupado = true;
      _mensagemErro = null;
    });
    try {
      final dados = await _post('/classes/$id/sessions/start');
      if (!mounted) return;
      _aplicarSessao(Map<String, dynamic>.from(dados['session'] as Map));
      _iniciarCiclo();
    } catch (e) {
      if (mounted) setState(() => _mensagemErro = _erroDe(e));
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  // QR a cada 15 s; registros e código a cada 5 s
  void _iniciarCiclo() {
    _timer?.cancel();
    _ticks = 0;
    _gerarQr();
    _atualizarTudo();
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (!mounted || !_aulaAtiva) return;
      _ticks++;
      _atualizarTudo();
      if (_ticks % 3 == 0) _gerarQr();
    });
  }

  Future<void> _atualizarTudo() async {
    await Future.wait([_atualizarRegistros(), _atualizarCodigo()]);
  }

  Future<void> _gerarQr() async {
    final id = _turmaSelecionada;
    if (id == null || !_aulaAtiva) return;
    try {
      final dados = await _post('/classes/$id/qr-token');
      if (!mounted) return;
      setState(() {
        _token = dados['token']?.toString();
        _tipo = dados['tipo']?.toString();
        _mensagemErro = null;
      });
    } catch (e) {
      if (mounted) setState(() => _mensagemErro = _erroDe(e));
    }
  }

  Future<void> _atualizarRegistros() async {
    final sid = _sessionId;
    if (sid == null) return;
    try {
      final r = await http.get(Uri.parse('$apiBaseUrl/sessions/$sid/entradas'));
      if (!mounted || r.statusCode != 200) return;
      final lista = (jsonDecode(r.body) as List)
          .map((e) => Map<String, dynamic>.from(e as Map))
          .toList();
      setState(() => _registros = lista);
    } catch (_) {}
  }

  Future<void> _atualizarCodigo() async {
    final sid = _sessionId;
    if (sid == null) return;
    try {
      final r = await http.get(Uri.parse('$apiBaseUrl/sessions/$sid/codigo'));
      if (!mounted || r.statusCode != 200) return;
      final dados = jsonDecode(r.body) as Map<String, dynamic>;
      setState(() {
        _codigoLiberado = dados['liberado'] == true;
        _codigoPodeUsar = dados['pode_usar'] == true;
      });
    } catch (_) {}
  }

  Future<void> _liberarCodigo() async {
    final sid = _sessionId;
    if (sid == null) return;
    setState(() => _ocupado = true);
    try {
      await _post('/sessions/$sid/liberar-codigo');
      await _atualizarCodigo();
      _mensagem('Código liberado para os atrasados.');
    } catch (e) {
      if (mounted) _mensagem(_erroDe(e), erro: true);
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  Future<void> _iniciarSaida() async {
    final sid = _sessionId;
    if (sid == null) return;
    final ok = await _perguntar(
      'Encerrar a chamada de entrada e gerar o QR de saída? '
      'Depois disso, os alunos só poderão registrar saída.',
      cancelar: 'Cancelar',
      confirmar: 'Confirmar',
    );
    if (!ok) return;
    setState(() => _ocupado = true);
    try {
      await _post(
        '/sessions/$sid/saida',
        corpo: {'content': _conteudo.text.trim()},
      );
      if (!mounted) return;
      setState(() => _emSaida = true);
      await _gerarQr();
      _mensagem('Chamada de saída iniciada.');
    } catch (e) {
      if (mounted) _mensagem(_erroDe(e), erro: true);
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  Future<void> _finalizarAula() async {
    final sid = _sessionId;
    if (sid == null) return;

    final semConteudo = _conteudo.text.trim().isEmpty;
    final ok = semConteudo
        ? await _perguntar(
            'Você não escreveu o conteúdo da aula. Depois de finalizar, '
            'ninguém mais poderá fazer a chamada. Deseja finalizar mesmo assim?',
            cancelar: 'Voltar',
            confirmar: 'Finalizar mesmo assim',
          )
        : await _perguntar(
            'Finalizar a aula? Depois disso, ninguém mais poderá registrar presença.',
            cancelar: 'Cancelar',
            confirmar: 'Finalizar',
          );
    if (!ok) return;

    setState(() => _ocupado = true);
    try {
      await _post(
        '/sessions/$sid/encerrar',
        corpo: {'content': _conteudo.text.trim()},
      );
      _timer?.cancel();
      if (!mounted) return;
      setState(() {
        _aulaAtiva = false;
        _emSaida = false;
        _sessionId = null;
        _codigoManual = null;
        _token = null;
        _registros = [];
        _codigoLiberado = false;
        _codigoPodeUsar = false;
        _conteudo.clear();
      });
      _mensagem('Aula finalizada e registrada no relatório.');
    } catch (e) {
      if (mounted) _mensagem(_erroDe(e), erro: true);
    } finally {
      if (mounted) setState(() => _ocupado = false);
    }
  }

  Widget _cartao({required Widget child}) {
    return Card(
      elevation: 2,
      margin: const EdgeInsets.only(bottom: 16),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: child,
      ),
    );
  }

  Widget _linhaRegistro(Map<String, dynamic> r) {
    final atrasado = r['status'] == 'Atrasado';
    final saida = r['saida'];
    final minutos = r['min_apos_inicio'] ?? 0;

    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Icon(
            atrasado ? Icons.schedule : Icons.check_circle,
            size: 18,
            color: atrasado ? Colors.orange : Colors.green,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              r['aluno']?.toString() ?? '',
              overflow: TextOverflow.ellipsis,
            ),
          ),
          Text(
            '${r['entrada'] ?? '--:--'}'
            '${atrasado ? ' (+$minutos min)' : ''}'
            '${saida != null ? ' · saiu $saida' : ''}',
            style: const TextStyle(fontSize: 12, color: Colors.grey),
          ),
        ],
      ),
    );
  }

  Widget _secaoRegistros() {
    final visiveis = _registros
        .where((r) => _mostrarAtrasados || r['status'] != 'Atrasado')
        .take(5)
        .toList();

    return _cartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Expanded(
                child: Text(
                  'Últimos registros',
                  style: TextStyle(fontWeight: FontWeight.bold, fontSize: 16),
                ),
              ),
              IconButton(
                tooltip: _mostrarAtrasados
                    ? 'Ocultar atrasados'
                    : 'Mostrar atrasados',
                icon: Icon(
                  _mostrarAtrasados ? Icons.visibility : Icons.visibility_off,
                ),
                onPressed: () =>
                    setState(() => _mostrarAtrasados = !_mostrarAtrasados),
              ),
            ],
          ),
          const SizedBox(height: 4),
          if (visiveis.isEmpty)
            const Text('Nenhum registro para exibir.')
          else
            ...visiveis.map(_linhaRegistro),
        ],
      ),
    );
  }

  Widget _secaoCodigo() {
    if (_codigoPodeUsar && _codigoManual != null) {
      return _cartao(
        child: Column(
          children: [
            Row(
              children: [
                const Expanded(
                  child: Text(
                    'Código para atrasados',
                    style: TextStyle(fontWeight: FontWeight.bold),
                  ),
                ),
                IconButton(
                  tooltip: _mostrarCodigo ? 'Ocultar código' : 'Mostrar código',
                  icon: Icon(
                    _mostrarCodigo ? Icons.visibility : Icons.visibility_off,
                  ),
                  onPressed: () =>
                      setState(() => _mostrarCodigo = !_mostrarCodigo),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              _mostrarCodigo
                  ? _codigoManual!
                  : '•' * _codigoManual!.length,
              style: const TextStyle(
                fontSize: 32,
                fontWeight: FontWeight.bold,
                letterSpacing: 8,
                color: Colors.blue,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              _codigoLiberado
                  ? 'Liberado pelo professor'
                  : 'Liberado automaticamente (passaram 15 min)',
              style: const TextStyle(fontSize: 12, color: Colors.grey),
            ),
          ],
        ),
      );
    }

    return _cartao(
      child: Column(
        children: [
          const Text(
            'Código para atrasados',
            style: TextStyle(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          const Text(
            'O código fica oculto até você liberar. '
            'Ele também é liberado sozinho após 15 min.',
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 13),
          ),
          const SizedBox(height: 12),
          SizedBox(
            width: double.infinity,
            child: ElevatedButton.icon(
              onPressed: _ocupado ? null : _liberarCodigo,
              icon: const Icon(Icons.lock_open),
              label: const Text('Liberar código para atrasados'),
            ),
          ),
        ],
      ),
    );
  }

  Widget _secaoQr() {
    final rotulo = _tipo == 'saida' ? 'saída' : 'entrada';
    return _cartao(
      child: Column(
        children: [
          if (_token != null)
            Container(
              padding: const EdgeInsets.all(12),
              color: Colors.white,
              child: QrImageView(
                data: _token!,
                version: QrVersions.auto,
                size: 220,
              ),
            )
          else
            const SizedBox(
              height: 220,
              child: Center(child: CircularProgressIndicator()),
            ),
          const SizedBox(height: 12),
          Text(
            'QR de $rotulo · atualiza sozinho a cada 15 s',
            textAlign: TextAlign.center,
            style: const TextStyle(fontSize: 13, color: Colors.grey),
          ),
        ],
      ),
    );
  }

  Widget _secaoFinalizar() {
    return _cartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          const Text(
            'Conteúdo da aula',
            style: TextStyle(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _conteudo,
            maxLines: 3,
            decoration: const InputDecoration(
              hintText: 'Ex: Revisão de SQL e exercícios de JOIN',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          SizedBox(
            height: 52,
            child: ElevatedButton(
              onPressed: _ocupado ? null : _finalizarAula,
              style: ElevatedButton.styleFrom(
                backgroundColor: Colors.red,
                foregroundColor: Colors.white,
              ),
              child: const Text('Finalizar aula'),
            ),
          ),
        ],
      ),
    );
  }

  Widget _botaoSaida() {
    return SizedBox(
      height: 52,
      child: ElevatedButton.icon(
        onPressed: _ocupado ? null : _iniciarSaida,
        icon: const Icon(Icons.logout),
        label: const Text('Encerrar aula e gerar QR de saída'),
        style: ElevatedButton.styleFrom(
          backgroundColor: Colors.orange,
          foregroundColor: Colors.white,
        ),
      ),
    );
  }

  List<Widget> _conteudoAula() {
    return [
      _cartao(
        child: Text(
          _emSaida ? 'Chamada de saída' : 'Chamada de entrada em andamento',
          textAlign: TextAlign.center,
          style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 18),
        ),
      ),
      _secaoQr(),
      if (!_emSaida) _secaoCodigo(),
      _secaoRegistros(),
      if (_emSaida) _secaoFinalizar() else _botaoSaida(),
      const SizedBox(height: 8),
    ];
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Chamada por QR Code'),
        centerTitle: true,
      ),
      body: SafeArea(
        child: _carregandoTurmas
            ? const Center(child: CircularProgressIndicator())
            : SingleChildScrollView(
                padding: const EdgeInsets.all(20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    DropdownButtonFormField<int>(
                      value: _turmaSelecionada,
                      isExpanded: true,
                      decoration: const InputDecoration(
                        labelText: 'Disciplina / Turma',
                        border: OutlineInputBorder(),
                      ),
                      items: _turmas
                          .map((t) {
                            final id = int.tryParse(t['id'].toString());
                            if (id == null) return null;
                            return DropdownMenuItem<int>(
                              value: id,
                              child: Text(
                                _nomeTurma(t),
                                overflow: TextOverflow.ellipsis,
                              ),
                            );
                          })
                          .whereType<DropdownMenuItem<int>>()
                          .toList(),
                      onChanged: (_aulaAtiva || _ocupado)
                          ? null
                          : (int? valor) {
                              if (valor != null) _selecionarTurma(valor);
                            },
                    ),
                    const SizedBox(height: 20),

                    if (_turmaSelecionada != null && !_aulaAtiva)
                      SizedBox(
                        height: 52,
                        child: ElevatedButton.icon(
                          onPressed: _ocupado ? null : _iniciarAula,
                          icon: const Icon(Icons.play_arrow),
                          label: const Text('Iniciar aula'),
                          style: ElevatedButton.styleFrom(
                            backgroundColor: Colors.blue,
                            foregroundColor: Colors.white,
                          ),
                        ),
                      ),

                    if (_aulaAtiva) ..._conteudoAula(),

                    if (_mensagemErro != null) ...[
                      const SizedBox(height: 12),
                      Container(
                        padding: const EdgeInsets.all(12),
                        decoration: BoxDecoration(
                          color: Colors.red.shade50,
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          _mensagemErro!,
                          textAlign: TextAlign.center,
                          style: const TextStyle(color: Colors.red),
                        ),
                      ),
                    ],

                    const SizedBox(height: 24),
                    OutlinedButton.icon(
                      onPressed: () => Navigator.maybePop(context),
                      icon: const Icon(Icons.arrow_back),
                      label: const Text('Voltar'),
                    ),
                  ],
                ),
              ),
      ),
    );
  }
}