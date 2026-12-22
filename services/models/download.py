from urllib.request import urlretrieve
from hashlib import sha256

for name, model, revision, digest in [
 ("encoder","Xenova/all-MiniLM-L6-v2","751bff37182d3f1213fa05d7196b954e230abad9","afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1"),
 ("generator","onnx-community/Qwen2.5-0.5B-Instruct","22942cb7d7ba4cc81bb4673549ca4d4614469b5e","41834041ab1b29eff9fc592f1a29a1844133aea35832ea9fa91682be13016100")]:
    url=f"https://huggingface.co/{model}/resolve/{revision}/"
    urlretrieve(url+"tokenizer.json", name+".json")
    urlretrieve(url+"onnx/model_quantized.onnx", name+".onnx")
    h=sha256()
    with open(name+".onnx","rb") as stream:
        for block in iter(lambda:stream.read(1048576),b""):
            h.update(block)
    if h.hexdigest()!=digest:
        raise ValueError(name)
