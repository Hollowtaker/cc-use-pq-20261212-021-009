export const headerBytes=12;
export const cellBytes=64;
export const packedLimit=12*1024*1024;
export const unpackedBudget=32*1024*1024;
export const boxLimit=256*1024;
export const maxBoxes=700;
export const format=Buffer.from("BQT2");

export function size(value:unknown,min:number,max:number,message:string) {
  if (typeof value!=="number" || !Number.isSafeInteger(value) || value<min || value>max) throw new RangeError(message);
  return value;
}

export function code(value:unknown) {
  if (typeof value!=="string" || !/^[A-Z][A-Z0-9_-]{1,15}$/.test(value)) throw new TypeError("invalid inventory label");
  return value;
}

export function properties(value:unknown,keys:string[]) {
  if (!value || typeof value!=="object" || Array.isArray(value)
      || Object.keys(value).length!==keys.length || !keys.every(key=>Object.hasOwn(value,key))) {
    throw new TypeError("record does not match the crate contract");
  }
  return value as {[key:string]:unknown};
}
