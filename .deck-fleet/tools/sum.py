import json,sys
d=json.load(open(sys.argv[1]))
print("parity",d["parity"])
for l in ("es","en"):
  print(l,"errors",d[l]["errors"])
  for k,v in d[l]["res"].items():
    kinds=sorted(set(p[2].split(" ")[0]+" "+p[2].split(" ")[1] for p in v["probs"]))
    print(" ",k,"area min/med",v["minArea"],v["medArea"],"font",round(v["minFont"],1),"probs",v["nprobs"],kinds[:4])
