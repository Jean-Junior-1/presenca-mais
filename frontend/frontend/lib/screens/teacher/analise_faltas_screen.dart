import 'dart:convert';
import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:http/http.dart' as http;
import 'package:printing/printing.dart';

import '../../core/constants/api_config.dart';
import '../../core/constants/app_colors.dart';

class AnaliseFaltasScreen extends StatefulWidget {
  const AnaliseFaltasScreen({super.key});

  @override
  State<AnaliseFaltasScreen> createState() => _AnaliseFaltasScreenState();
}

class _AnaliseFaltasScreenState extends State<AnaliseFaltasScreen> {
  List<dynamic> _justificativas = [];
  bool _carregando = true;
  String _filtro = 'Pendente';

  static const _filtros = {
    'Pendente': 'Pendentes',
    'Aceito': 'Aceitas',
    'Recusado': 'Recusadas',
  };

  @override
  void initState() {
    super.initState();
    _carregar();
  }

  void _mostrarMensagem(String texto, {bool erro = false}) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(texto),
        backgroundColor: erro ? Colors.red : Colors.green,
      ),
    );
  }

  Future<void> _carregar() async {
    setState(() => _carregando = true);
    try {
      final response = await http.get(
        Uri.parse('$apiBaseUrl/teacher/certificates?status=$_filtro'),
      );
      if (!mounted) return;
      if (response.statusCode == 200) {
        setState(() => _justificativas = jsonDecode(response.body));
      } else {
        _mostrarMensagem('Erro ao carregar justificativas.', erro: true);
      }
    } catch (_) {
      _mostrarMensagem('Sem ligação ao servidor.', erro: true);
    } finally {
      if (mounted) setState(() => _carregando = false);
    }
  }

  Future<Map<String, dynamic>?> _buscarArquivo(Map<String, dynamic> cert) async {
    try {
      final response = await http.get(
        Uri.parse('$apiBaseUrl/certificates/${cert['id']}/file'),
      );
      if (response.statusCode != 200) {
        _mostrarMensagem('Arquivo não encontrado no servidor.', erro: true);
        return null;
      }
      final data = jsonDecode(response.body) as Map<String, dynamic>;
      final bytes = base64Decode(data['file_data'] as String);
      return {
        'name': (data['file_name'] ?? 'atestado').toString(),
        'type': (data['file_type'] ?? '').toString(),
        'bytes': bytes,
      };
    } catch (e) {
      _mostrarMensagem('Erro ao obter o arquivo: $e', erro: true);
      return null;
    }
  }

  Future<void> _baixarArquivo(Map<String, dynamic> cert) async {
    final arquivo = await _buscarArquivo(cert);
    if (arquivo == null) return;
    try {
      final caminho = await FilePicker.saveFile(
        dialogTitle: 'Salvar atestado',
        fileName: arquivo['name'] as String,
        bytes: arquivo['bytes'] as Uint8List,
      );
      if (caminho != null) {
        _mostrarMensagem('Arquivo salvo com sucesso.');
      }
    } catch (e) {
      _mostrarMensagem('Erro ao baixar: $e', erro: true);
    }
  }

  Future<void> _visualizarArquivo(Map<String, dynamic> cert) async {
    final arquivo = await _buscarArquivo(cert);
    if (arquivo == null || !mounted) return;

    final bytes = arquivo['bytes'] as Uint8List;
    final tipo = arquivo['type'] as String;
    final nome = arquivo['name'] as String;

    if (tipo == 'application/pdf') {
      await Navigator.push(
        context,
        MaterialPageRoute(
          builder: (_) => Scaffold(
            appBar: AppBar(
              title: Text(nome, overflow: TextOverflow.ellipsis),
              backgroundColor: AppColors.surface,
              foregroundColor: AppColors.primary,
            ),
            body: PdfPreview(
              build: (_) async => bytes,
              pdfFileName: nome,
              canChangeOrientation: false,
              canChangePageFormat: false,
            ),
          ),
        ),
      );
    } else {
      await showDialog(
        context: context,
        builder: (ctx) => Dialog(
          child: SizedBox(
            width: MediaQuery.of(ctx).size.width * 0.9,
            height: MediaQuery.of(ctx).size.height * 0.7,
            child: InteractiveViewer(
              child: Image.memory(bytes, fit: BoxFit.contain),
            ),
          ),
        ),
      );
    }
  }

  Future<void> _decidir(Map<String, dynamic> cert, String decisao,
      {String? orientacao}) async {
    try {
      final response = await http.patch(
        Uri.parse('$apiBaseUrl/certificates/${cert['id']}/decision'),
        headers: {'Content-Type': 'application/json'},
        body: jsonEncode({'decision': decisao, 'feedback': orientacao}),
      );
      if (response.statusCode == 200) {
        _mostrarMensagem(decisao == 'Aceito'
            ? 'Falta compensada e aluno notificado.'
            : 'Justificativa recusada e aluno notificado.');
        _carregar();
      } else {
        final data = jsonDecode(response.body);
        _mostrarMensagem(data['error'] ?? 'Erro ao registrar decisão.',
            erro: true);
      }
    } catch (_) {
      _mostrarMensagem('Sem ligação ao servidor.', erro: true);
    }
  }

  Future<void> _recusar(Map<String, dynamic> cert) async {
    final controller = TextEditingController();
    final texto = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Recusar justificativa'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'Escreva o que o aluno deve corrigir. Essa mensagem será enviada como notificação.',
              style: TextStyle(fontSize: 13),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: controller,
              maxLines: 4,
              decoration: const InputDecoration(
                hintText: 'Ex: Anexe o atestado com carimbo e assinatura do médico.',
                border: OutlineInputBorder(),
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancelar'),
          ),
          ElevatedButton(
            onPressed: () => Navigator.pop(ctx, controller.text.trim()),
            child: const Text('Recusar'),
          ),
        ],
      ),
    );
    controller.dispose();

    if (texto == null) return;
    if (texto.length < 10) {
      _mostrarMensagem('Escreva uma orientação com pelo menos 10 caracteres.',
          erro: true);
      return;
    }
    await _decidir(cert, 'Recusado', orientacao: texto);
  }

  Widget _chipFiltro(String valor, String rotulo) {
    final selecionado = _filtro == valor;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: ChoiceChip(
        label: Text(rotulo),
        selected: selecionado,
        selectedColor: AppColors.primary,
        labelStyle: TextStyle(
          color: selecionado ? Colors.white : AppColors.textSecondary,
        ),
        onSelected: (_) {
          setState(() => _filtro = valor);
          _carregar();
        },
      ),
    );
  }

  String _formatarData(dynamic iso) {
    final texto = iso?.toString() ?? '';
    if (texto.length < 10) return 'data não informada';
    final partes = texto.substring(0, 10).split('-');
    if (partes.length != 3) return 'data não informada';
    return '${partes[2]}/${partes[1]}/${partes[0]}';
  }

  Widget _buildCard(Map<String, dynamic> cert) {
    final pendente = cert['status'] == 'Pendente';
    final aceito = cert['status'] == 'Aceito';
    final corStatus =
        pendente ? Colors.orange : (aceito ? Colors.green : Colors.red);
    final reenvio = cert['parent_id'] != null;

    return Card(
      margin: const EdgeInsets.only(bottom: 16),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    cert['student_name'] ?? 'Aluno',
                    style: const TextStyle(
                        fontWeight: FontWeight.bold, fontSize: 16),
                  ),
                ),
                Container(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                  decoration: BoxDecoration(
                    color: corStatus.withValues(alpha: 0.15),
                    borderRadius: BorderRadius.circular(12),
                  ),
                  child: Text(
                    reenvio ? '${cert['status']} · Reenviada' : cert['status'],
                    style: TextStyle(
                        color: corStatus,
                        fontSize: 12,
                        fontWeight: FontWeight.w600),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Text(
              '${cert['materia']} · ${cert['turma']} · Ocorrido em ${_formatarData(cert['occurrence_date'])}',
              style: const TextStyle(
                  color: AppColors.textSecondary, fontSize: 13),
            ),
            const SizedBox(height: 12),
            Text(cert['reason'] ?? ''),
            if (cert['teacher_feedback'] != null) ...[
              const SizedBox(height: 8),
              Text(
                'Orientação enviada: ${cert['teacher_feedback']}',
                style: const TextStyle(
                    fontSize: 13, fontStyle: FontStyle.italic),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                const Icon(Icons.attach_file,
                    size: 16, color: AppColors.textSecondary),
                const SizedBox(width: 4),
                Expanded(
                  child: Text(
                    cert['file_name'] ?? 'Sem arquivo',
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 13),
                  ),
                ),
                TextButton.icon(
                  onPressed: () => _visualizarArquivo(cert),
                  icon: const Icon(Icons.visibility, size: 18),
                  label: const Text('Visualizar'),
                ),
                TextButton.icon(
                  onPressed: () => _baixarArquivo(cert),
                  icon: const Icon(Icons.download, size: 18),
                  label: const Text('Baixar'),
                ),
              ],
            ),
            if (pendente) ...[
              const Divider(),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton.icon(
                      onPressed: () => _recusar(cert),
                      icon: const Icon(Icons.close, color: Colors.red),
                      label: const Text('Recusar',
                          style: TextStyle(color: Colors.red)),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: ElevatedButton.icon(
                      onPressed: () => _decidir(cert, 'Aceito'),
                      icon: const Icon(Icons.check, color: Colors.white),
                      label: const Text('Aceitar',
                          style: TextStyle(color: Colors.white)),
                      style: ElevatedButton.styleFrom(
                          backgroundColor: Colors.green),
                    ),
                  ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(
        title: const Text('Análise de Faltas'),
        backgroundColor: AppColors.surface,
        foregroundColor: AppColors.primary,
        elevation: 0,
      ),
      body: Column(
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(16),
            child: Row(
              children:
                  _filtros.entries.map((e) => _chipFiltro(e.key, e.value)).toList(),
            ),
          ),
          Expanded(
            child: _carregando
                ? const Center(child: CircularProgressIndicator())
                : _justificativas.isEmpty
                    ? const Center(
                        child: Text('Nenhuma justificativa nesta lista.'))
                    : RefreshIndicator(
                        onRefresh: _carregar,
                        child: ListView(
                          padding:
                              const EdgeInsets.symmetric(horizontal: 16),
                          children: _justificativas
                              .map((c) => _buildCard(c as Map<String, dynamic>))
                              .toList(),
                        ),
                      ),
          ),
        ],
      ),
    );
  }
}