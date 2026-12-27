"""Fetch recent relevant papers from the official arXiv Atom API."""
from __future__ import annotations
import re, time, xml.etree.ElementTree as ET
from typing import Any
import requests

ARXIV="http://export.arxiv.org/api/query"
TOPICS={
 "hyperdimensional computing":'all:"hyperdimensional computing" OR all:"vector symbolic architectures"',
 "hyperbolic neural networks":'all:"hyperbolic neural network" OR all:"Poincare embeddings"',
 "tensor networks":'all:"tensor networks" OR all:"matrix product states"'
}
NS={"a":"http://www.w3.org/2005/Atom"}
def fetch_recent(max_results:int=5, timeout:float=20)->list[dict[str,Any]]:
    papers=[]
    for topic,query in TOPICS.items():
        params={"search_query":query,"start":0,"max_results":max(1,min(max_results,10)),
                "sortBy":"submittedDate","sortOrder":"descending"}
        response=requests.get(ARXIV,params=params,timeout=timeout,
            headers={"User-Agent":"VishnResearchEngine/0.1 (academic literature ingestion)"})
        response.raise_for_status()
        root=ET.fromstring(response.text)
        for entry in root.findall("a:entry",NS):
            title=" ".join((entry.findtext("a:title",default="",namespaces=NS)).split())
            summary=" ".join((entry.findtext("a:summary",default="",namespaces=NS)).split())
            link=entry.find("a:id",NS)
            authors=[a.findtext("a:name",default="",namespaces=NS) for a in entry.findall("a:author",NS)]
            published=entry.findtext("a:published",default="",namespaces=NS)
            if not title or not summary: continue
            # Store abstract-derived mathematical signals without pretending to parse proofs.
            signals=[]
            for pattern in [r"\b(?:embedding|curvature|dimension|tensor|rank|complexity|bound|loss|similarity|memory)\b"]:
                signals.extend(re.findall(pattern,summary,re.I))
            papers.append({"topic":topic,"title":title,"abstract":summary[:5000],
                "authors":authors[:12],"published":published,"url":link.text if link is not None else "",
                "mathematical_terms":sorted(set(x.lower() for x in signals))})
        time.sleep(1.0)
    unique={p["url"]:p for p in papers}
    return sorted(unique.values(),key=lambda p:p["published"],reverse=True)
