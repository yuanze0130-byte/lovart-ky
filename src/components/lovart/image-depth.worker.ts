import { env, pipeline, RawImage } from '@huggingface/transformers';

env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;

self.onmessage = async ({ data }: MessageEvent<{ pixels: Uint8ClampedArray; width: number; height: number }>) => {
  try {
    const estimator = await pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', {
      revision: '4472b7362082ad9968fee890ca0f1e5aca36b93d',
      dtype: 'q8',
      device: 'wasm',
    });
    self.postMessage({ status: 'running' });
    const output = await estimator(new RawImage(data.pixels, data.width, data.height, 4));
    if (Array.isArray(output)) throw new Error('Expected one depth image');
    const { depth } = output;
    self.postMessage({ status: 'done', pixels: depth.data, width: depth.width, height: depth.height });
  } catch {
    self.postMessage({ status: 'error' });
  }
};

