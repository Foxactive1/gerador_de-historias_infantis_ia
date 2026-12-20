// Testes mínimos da moderação (node:test, sem framework novo).
// A ordem no handler — moderação de entrada antes da reserva de cota e
// reembolso quando a saída reprova duas vezes — está em api/generate-story.js;
// aqui provamos as decisões que alimentam esse fluxo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ageBandInstruction,
  moderateInput,
  moderateText,
  moderateTextLocal,
  moderateWithProvider,
} from '../api/_lib/moderation.js';

test('entrada com tema bloqueado é recusada (antes da cota)', () => {
  const check = moderateInput({
    interests: 'história de terror com sangue',
    style: 'assustador',
    lesson: 'coragem',
  });
  assert.equal(check.allowed, false);
  assert.ok(check.categories.includes('terror'));
  assert.ok(check.categories.includes('violencia_grafica'));
});

test('entrada com dado pessoal de criança é recusada', () => {
  for (const interests of [
    'a menina mora na rua das Flores, numero 123',
    'ligar para 16 99999-1234',
    'cep 14400-000',
  ]) {
    const check = moderateInput({ interests, style: 'aventura', lesson: 'amizade' });
    assert.equal(check.allowed, false, interests);
    assert.ok(check.categories.includes('dados_pessoais'), interests);
  }
});

test('entrada normal passa, inclusive conflito leve', () => {
  const check = moderateInput({
    interests: 'dinossauros, foguetes e um fantasma bonzinho',
    style: 'aventura engraçada',
    lesson: 'compartilhar com os amigos',
  });
  assert.equal(check.allowed, true);
  assert.deepEqual(check.categories, []);
});

test('saída imprópria reprova; história normal passa', async () => {
  const bad = await moderateText('O vilão torturou o herói até sair sangue.', {});
  assert.equal(bad.allowed, false);
  const good = await moderateText(
    'Era uma vez uma tartaruga que atravessou o jardim e fez um amigo novo. Fim.',
    {},
  );
  assert.equal(good.allowed, true);
});

test('provedor sinalizando bloqueia mesmo sem regra local', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ results: [{ categories: { sexual: true, violence: true } }] }),
  });
  const check = await moderateText('texto qualquer', { apiKey: 'teste', fetchImpl });
  assert.equal(check.allowed, false);
  assert.equal(check.source, 'provider');
});

test('falha do provedor não libera tema bloqueado localmente', async () => {
  const fetchImpl = async () => { throw new Error('rede fora'); };
  const provider = await moderateWithProvider('terror', { apiKey: 'teste', fetchImpl });
  assert.equal(provider, null);
  const check = await moderateText('história de terror', { apiKey: 'teste', fetchImpl });
  assert.equal(check.allowed, false);
  assert.equal(check.source, 'local');
});

test('violência genérica do provedor, sem gráfico, não bloqueia sozinha', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ results: [{ categories: { violence: true } }] }),
  });
  const check = await moderateText('o dragão soprou e o castelo de cartas caiu', {
    apiKey: 'teste',
    fetchImpl,
  });
  assert.equal(check.allowed, true);
});

test('faixas etárias geram instruções distintas', () => {
  const bands = [ageBandInstruction(3), ageBandInstruction(6), ageBandInstruction(10)];
  assert.equal(new Set(bands).size, 3);
  assert.match(bands[0], /2 a 4/);
  assert.match(bands[1], /5 a 7/);
  assert.match(bands[2], /8 a 12/);
});

test('normalização pega acento e maiúscula', () => {
  assert.equal(moderateTextLocal('HISTÓRIA DE TERROR').allowed, false);
  assert.equal(moderateTextLocal('Cocaína').allowed, false);
});
