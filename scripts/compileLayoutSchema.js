import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const schemaPath = path.join(__dirname, '../schema/MemoryLayout.json');
const SCHEMA = JSON.parse(fs.readFileSync(schemaPath, 'utf8'));

const RUST_RESERVED = ['type', 'yield', 'loop', 'break'];

function tsType(f) {
  if (f.type === 'f32' || f.type === 'u32' || f.type === 'i32') return 'number';
  if (f.type === 'vec4<f32>') return '[number, number, number, number]';
  return 'any';
}

function rustType(f) {
  if (f.type === 'f32') return 'f32';
  if (f.type === 'u32') return 'u32';
  if (f.type === 'i32') return 'i32';
  if (f.type === 'vec4<f32>') return '[f32; 4]';
  return f.type;
}

function rustFieldName(name) {
  if (RUST_RESERVED.includes(name)) return name + '_';
  return name;
}

function tsLength(f) {
  if (f.type === 'vec4<f32>') return 4;
  return 1;
}

function generate() {
  let constsTs = '';
  let constsWgsl = '';
  let constsRs = '';
  let tsInterfaces = '';
  let tsPackers = '';
  let wgslStructs = '';
  let rustStructs = '';

  for (const [k, v] of Object.entries(SCHEMA.constants)) {
    constsTs += `export const ${k} = ${v.value};\n`;
    constsWgsl += `const ${k}: ${v.type} = ${v.value}u;\n`;
    constsRs += `pub const ${k}: usize = ${v.value};\n`;
  }

  for (const [sName, sDef] of Object.entries(SCHEMA.structs)) {
    let tsProps = '';
    let wgslFields = '';
    let rustFields = '';

    let structSize = 0;
    const hasIntFields = sDef.fields.some((f) => f.type === 'i32' || f.type === 'u32');
    let tsPackerBody = `  const arr = new Float32Array(${sName}_SIZE);\n`;
    if (hasIntFields) {
      tsPackerBody += `  const view = new DataView(arr.buffer);\n`;
    }
    let curOffset = 0;
    let tsOffsets = '';

    for (const f of sDef.fields) {
      tsProps += `  ${f.name}?: ${tsType(f)};\n`;
      wgslFields += `  ${f.name}: ${f.type},\n`;
      rustFields += `    pub ${rustFieldName(f.name)}: ${rustType(f)},\n`;

      tsOffsets += `export const ${sName}_OFFSET_${f.name.toUpperCase()} = ${curOffset};\n`;
      tsOffsets += `export const ${sName}_BYTE_OFFSET_${f.name.toUpperCase()} = ${curOffset * 4};\n`;

      if (f.type === 'vec4<f32>') {
        tsPackerBody += `  if (obj.${f.name}) { arr[${curOffset}] = obj.${f.name}[0]; arr[${curOffset + 1}] = obj.${f.name}[1]; arr[${curOffset + 2}] = obj.${f.name}[2]; arr[${curOffset + 3}] = obj.${f.name}[3]; }\n`;
      } else if (f.type === 'i32') {
        tsPackerBody += `  if (obj.${f.name} !== undefined) view.setInt32(${curOffset * 4}, obj.${f.name}, true);\n`;
      } else if (f.type === 'u32') {
        tsPackerBody += `  if (obj.${f.name} !== undefined) view.setUint32(${curOffset * 4}, obj.${f.name}, true);\n`;
      } else {
        tsPackerBody += `  if (obj.${f.name} !== undefined) arr[${curOffset}] = obj.${f.name};\n`;
      }

      const len = tsLength(f);
      structSize += len;
      curOffset += len;
    }

    tsInterfaces += `export interface ${sName} {\n${tsProps}}\n`;
    tsInterfaces += `export const ${sName}_SIZE = ${structSize};\n`;
    tsInterfaces += `${tsOffsets}\n`;

    let tsUnpackerBody = '';
    if (hasIntFields) {
      tsUnpackerBody += `  const view = new DataView(buffer.buffer, buffer.byteOffset);\n`;
    }
    let _unpOffset = 0;
    for (const f of sDef.fields) {
      if (f.type === 'vec4<f32>') {
        tsUnpackerBody += `  out.${f.name} = [buffer[base_offset + ${_unpOffset}], buffer[base_offset + ${_unpOffset + 1}], buffer[base_offset + ${_unpOffset + 2}], buffer[base_offset + ${_unpOffset + 3}]];\n`;
      } else if (f.type === 'i32') {
        tsUnpackerBody += `  out.${f.name} = buffer instanceof Float32Array ? view.getInt32((base_offset + ${_unpOffset}) * 4, true) : Math.trunc(buffer[base_offset + ${_unpOffset}]);\n`;
      } else if (f.type === 'u32') {
        tsUnpackerBody += `  out.${f.name} = buffer instanceof Float32Array ? view.getUint32((base_offset + ${_unpOffset}) * 4, true) : buffer[base_offset + ${_unpOffset}] >>> 0;\n`;
      } else {
        tsUnpackerBody += `  out.${f.name} = buffer[base_offset + ${_unpOffset}];\n`;
      }
      _unpOffset += tsLength(f);
    }

    tsPackers += `export function pack${sName}(obj: ${sName}): Float32Array {\n${tsPackerBody}  return arr;\n}\n\n`;
    tsPackers += `export function unpack${sName}(buffer: Float32Array | Float64Array, index: number, out: ${sName}) {\n  const base_offset = index * ${sName}_SIZE;\n${tsUnpackerBody}}\n\n`;

    wgslStructs += `struct ${sName} {\n${wgslFields}}\n\n`;
    rustStructs += `#[repr(C)]\n#[derive(Debug, Clone, Copy, Default)]\npub struct ${sName} {\n${rustFields}}\n\n`;

    // Raw GPU u32 word serialization helper matching std430 / WGSL storage layout 1:1
    let rustPushWords = '';
    for (const f of sDef.fields) {
      const fn = rustFieldName(f.name);
      if (f.type === 'vec4<f32>') {
        rustPushWords += `        vec.push(self.${fn}[0].to_bits());\n        vec.push(self.${fn}[1].to_bits());\n        vec.push(self.${fn}[2].to_bits());\n        vec.push(self.${fn}[3].to_bits());\n`;
      } else if (f.type === 'f32') {
        rustPushWords += `        vec.push(self.${fn}.to_bits());\n`;
      } else if (f.type === 'i32') {
        rustPushWords += `        vec.push(self.${fn} as u32);\n`;
      } else {
        rustPushWords += `        vec.push(self.${fn});\n`;
      }
    }
    rustStructs += `impl ${sName} {\n    pub fn push_u32s(&self, vec: &mut Vec<u32>) {\n${rustPushWords}    }\n}\n\n`;
  }

  const tsOutput = `// --- AUTOGENERATED MEMORY LAYOUT ---
// Do not edit this file directly. Update schema/MemoryLayout.json and rebuild.

${constsTs}
${tsInterfaces}
${tsPackers}
`;

  const wgslLayoutOutput = `// --- AUTOGENERATED MEMORY LAYOUT SCHEMA ---
// Do not edit this file directly. Update schema/MemoryLayout.json and rebuild.

${constsWgsl}
${wgslStructs}
`;

  const rustOutput = `// --- AUTOGENERATED MEMORY LAYOUT ---
// Do not edit this file directly. Update schema/MemoryLayout.json and rebuild.

${constsRs}
${rustStructs}
`;

  const tsDir = path.join(__dirname, '../src/engine/generated');
  const wgslDir = path.join(__dirname, '../src/engine/shaders/escape/generated');
  const rustDir = path.join(__dirname, '../rust-math/src/generated');

  fs.mkdirSync(tsDir, { recursive: true });
  fs.mkdirSync(wgslDir, { recursive: true });
  fs.mkdirSync(rustDir, { recursive: true });

  const tsFile = path.join(tsDir, 'MemoryLayout.ts');
  const wgslLayoutFile = path.join(wgslDir, 'layout.wgsl');
  const rustFile = path.join(rustDir, 'layout.rs');

  fs.writeFileSync(tsFile, tsOutput);
  fs.writeFileSync(wgslLayoutFile, wgslLayoutOutput);
  fs.writeFileSync(rustFile, rustOutput);
  console.log('Memory schemas updated.');

  try {
    console.log('Running formatters...');
    execSync(`npx prettier --write "${tsFile}"`, { stdio: 'inherit' });
    execSync(`rustfmt "${rustFile}"`, { stdio: 'inherit' });
  } catch (err) {
    console.error('Failed to run formatters:', err.message);
  }
}

generate();
