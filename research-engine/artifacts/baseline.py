import math
def solve(input_data):
    op = input_data.get("operation", "sort")
    if op == "sort":
        return {"values": sorted(input_data.get("values", []))}
    if op == "dot_product":
        return {"value": sum(a*b for a,b in zip(input_data["left"], input_data["right"]))}
    if op == "matrix_multiply":
        left,right=input_data["left"],input_data["right"]
        return {"matrix":[[sum(left[i][k]*right[k][j] for k in range(len(right))) for j in range(len(right[0]))] for i in range(len(left))]}
    if op == "poincare_distance":
        x,y=input_data["left"],input_data["right"]
        c=float(input_data.get("curvature",1.0))
        nx=sum(v*v for v in x); ny=sum(v*v for v in y)
        delta=sum((a-b)*(a-b) for a,b in zip(x,y))
        return {"distance":round(math.acosh(1.0+2.0*c*delta/((1.0-c*nx)*(1.0-c*ny)))/math.sqrt(c),12)}
    if op == "hdc_similarity":
        a,b=input_data["left"],input_data["right"]
        return {"similarity":sum(x==y for x,y in zip(a,b))/max(1,len(a))}
    raise ValueError("unsupported operation")
