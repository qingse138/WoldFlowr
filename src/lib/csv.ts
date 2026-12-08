/** Parse CSV records lazily, preserving empty fields and newlines inside quoted fields. */
export function* parseCsv(text: string, delimiter = ','): Generator<string[], void> {
  if (delimiter.length !== 1 || delimiter === '"' || delimiter === '\r' || delimiter === '\n') {
    throw new TypeError('The CSV delimiter must be one character other than a quote or newline.');
  }

  let offset = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let record = 1;
  let fields: string[] = [];
  while (offset < text.length) {
    let field = '';
    if (text[offset] === '"') {
      let quote = text.indexOf('"', offset + 1);
      while (quote !== -1 && text[quote + 1] === '"') {
        field += text.slice(offset + 1, quote + 1);
        offset = quote + 1;
        quote = text.indexOf('"', offset + 1);
      }
      if (quote === -1) {
        throw new SyntaxError(`Unclosed quoted CSV field in record ${record}.`);
      }
      field += text.slice(offset + 1, quote);
      offset = quote + 1;
      const next = text[offset];
      if (next !== undefined && next !== delimiter && next !== '\n' && next !== '\r') {
        throw new SyntaxError(`Unexpected text after quoted CSV field in record ${record}.`);
      }
    } else {
      const start = offset;
      while (offset < text.length) {
        const char = text[offset];
        if (char === delimiter || char === '\n' || char === '\r') {
          break;
        }
        if (char === '"') {
          throw new SyntaxError(`Unexpected quote in unquoted CSV field in record ${record}.`);
        }
        offset++;
      }
      field = text.slice(start, offset);
    }
    fields.push(field);

    const separator = text[offset++];
    if (separator === delimiter) {
      if (offset === text.length) {
        fields.push('');
      }
      continue;
    }
    if (separator === '\r' && text[offset] === '\n') {
      offset++;
    }
    yield fields;
    fields = [];
    record++;
  }
  if (fields.length > 0) {
    yield fields;
  }
}
