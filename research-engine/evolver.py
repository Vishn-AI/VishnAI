"""Two-tier evolution: verified-prior updates and optional PEFT LoRA training."""
from __future__ import annotations
import json, os
from pathlib import Path
from typing import Any
ROOT=Path(__file__).resolve().parent
DATASET=ROOT/"evolution_dataset.jsonl"
OUT=ROOT/"distilled_artifacts"
STATE=ROOT/"data"/"evolution_state.json"

def fast_evolve(winners:list[dict[str,Any]])->dict[str,Any]:
    state=json.loads(STATE.read_text()) if STATE.exists() else {"version":1,"curvature":1.0,"prompt_priors":{},"verified_wins":0}
    for winner in winners:
        state["verified_wins"]+=1
        metrics=winner.get("metrics",{})
        latency=max(0.0,float(metrics.get("latency_ms",1000.0)))
        ram=max(0.0,float(metrics.get("peak_ram_mb",256.0)))
        quality=1.0/(1.0+latency/1000.0+ram/256.0)
        state["curvature"]=max(0.05,min(5.0,state["curvature"]+(quality-0.5)*0.02))
        name=winner.get("candidate_name","unknown")
        state["prompt_priors"][name]=state["prompt_priors"].get(name,0)+1
    STATE.parent.mkdir(parents=True,exist_ok=True)
    STATE.write_text(json.dumps(state,indent=2,sort_keys=True)+"\n")
    return state

def train_lora(base_model:str, epochs:int=1)->dict[str,Any]:
    """Fine-tune a causal LM adapter from verified winning records.

    Requires optional transformers, peft, datasets and a locally accessible base model.
    No weights are downloaded implicitly; pass an explicit local path or permitted model ID.
    """
    try:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer, Trainer, TrainingArguments
        from peft import LoraConfig, TaskType, get_peft_model
    except ImportError as exc:
        raise RuntimeError("LoRA training requires: pip install transformers peft accelerate") from exc
    rows=[]
    if DATASET.exists():
        for line in DATASET.read_text(encoding="utf-8").splitlines():
            try: row=json.loads(line)
            except json.JSONDecodeError: continue
            if row.get("output",{}).get("accepted") is True:
                rows.append({"text":json.dumps(row,ensure_ascii=False)})
    if len(rows)<2: raise RuntimeError("At least two verified winning trajectories are required")
    from torch.utils.data import Dataset
    tokenizer=AutoTokenizer.from_pretrained(base_model,local_files_only=os.getenv("VISHN_LOCAL_MODEL_ONLY","1")=="1")
    if tokenizer.pad_token is None: tokenizer.pad_token=tokenizer.eos_token
    class TrajectoryDataset(Dataset):
        def __len__(self): return len(rows)
        def __getitem__(self,index):
            encoded=tokenizer(rows[index]["text"],truncation=True,max_length=1024,padding="max_length",return_tensors="pt")
            item={k:v.squeeze(0) for k,v in encoded.items()}
            item["labels"]=item["input_ids"].clone()
            return item
    device="cuda" if torch.cuda.is_available() else ("mps" if hasattr(torch.backends,"mps") and torch.backends.mps.is_available() else "cpu")
    model=AutoModelForCausalLM.from_pretrained(base_model,local_files_only=os.getenv("VISHN_LOCAL_MODEL_ONLY","1")=="1")
    model.to(device)
    config=LoraConfig(task_type=TaskType.CAUSAL_LM,r=8,lora_alpha=16,lora_dropout=0.05,
        target_modules=os.getenv("VISHN_LORA_TARGET_MODULES","q_proj,v_proj").split(","))
    model=get_peft_model(model,config)
    OUT.mkdir(parents=True,exist_ok=True)
    args=TrainingArguments(output_dir=str(OUT/"training"),num_train_epochs=epochs,
        per_device_train_batch_size=1,gradient_accumulation_steps=4,learning_rate=2e-4,
        logging_steps=1,save_strategy="no",report_to=[],use_cpu=device=="cpu")
    Trainer(model=model,args=args,train_dataset=TrajectoryDataset()).train()
    adapter=OUT/"lora_adapter"; model.save_pretrained(adapter); tokenizer.save_pretrained(adapter)
    return {"device":device,"examples":len(rows),"adapter":str(adapter)}

if __name__=="__main__":
    import argparse
    parser=argparse.ArgumentParser(description="Train an optional PEFT LoRA adapter from verified research trajectories")
    parser.add_argument("--base-model",required=True,help="Local model directory or explicitly permitted model ID")
    parser.add_argument("--epochs",type=int,default=1)
    args=parser.parse_args()
    if args.epochs<1 or args.epochs>10: parser.error("--epochs must be between 1 and 10")
    print(json.dumps(train_lora(args.base_model,args.epochs),indent=2))
