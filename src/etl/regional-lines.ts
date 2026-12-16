import regionalLines from '../../data/coverage/n02-23-regional-lines.json';

export const regionalLineKeys = new Set(
  Object.entries(regionalLines).flatMap(([operator, lines]) => lines.map(line => operator + '\u0000' + line))
);

const jrOperators = new Set(['北海道旅客鉄道', '東日本旅客鉄道', '東海旅客鉄道', '西日本旅客鉄道', '四国旅客鉄道', '九州旅客鉄道']);

export function regionalLineKey(operator: string, line: string): string {
  return (jrOperators.has(operator) ? 'JR' : operator) + '\u0000' + line;
}
