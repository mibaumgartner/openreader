// The pinned onnxruntime-node release has no macOS x64 binding. Loading
// a different ABI in a worker thread can take down the entire process.
export const supportsNativeInference = !(process.platform === 'darwin' && process.arch === 'x64');
