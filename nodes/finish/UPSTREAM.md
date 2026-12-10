# Bundled Final Touch sources

- `clarity_crt.py` is the unchanged [Clarity FX file](https://github.com/PGCRT/CRT-Nodes/blob/4fd8825a0aaba3c9336e9f9a7d3e7b96e04660e5/py/Clarity_FX.py) from PGCRT/CRT-Nodes, licensed under MIT. See `LICENSE.CRT`.
- `deconvolution_kj.py` extracts the deconvolution algorithm and its Gaussian kernel helper from [Image Sharpen KJ](https://github.com/kijai/ComfyUI-KJNodes/blob/3775437db9f8ab0cca54d1afc79d589a9a27feb7/nodes/sharpen_nodes.py), licensed under GPL version 3. The Final Touch adapter retains the upstream strength-zero bypass. See `LICENSE.KJ`.
