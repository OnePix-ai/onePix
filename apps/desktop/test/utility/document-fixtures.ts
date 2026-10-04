import {ZipFile} from "yazl";
export function textPdf(scanned=false,active:boolean|"attachment"|"form"|"page-action"|"encrypted"=false){
 const objects=["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Kids [3 0 R] /Count 1 >>","<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>","<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
 if(active)objects[0]="<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert(1)) >> >>";
 if(scanned)objects[2]="<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /XObject << /Im1 6 0 R >> >> /Contents 5 0 R >>";
 const content=scanned?"q 100 0 0 100 0 0 cm /Im1 Do Q":"BT /F1 16 Tf 20 50 Td (onePix local document) Tj ET";objects.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
 if(active==="attachment"){objects[0]="<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles << /Names [(secret.txt) 6 0 R] >> >> >>";objects.push("<< /Type /Filespec /F (secret.txt) /EF << /F 7 0 R >> >>","<< /Type /EmbeddedFile /Length 6 >>\nstream\nsecret\nendstream");}
 if(active==="form"){objects[0]="<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] >> >>";objects[2]=objects[2]!.replace("/Contents 5 0 R","/Contents 5 0 R /Annots [6 0 R]");objects.push("<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /V (value) /Rect [10 10 80 30] /P 3 0 R >>");}
 if(active==="page-action"){objects[0]="<< /Type /Catalog /Pages 2 0 R >>";objects[2]=objects[2]!.replace("/Contents 5 0 R","/Contents 5 0 R /AA << /O << /S /JavaScript /JS (app.alert(1)) >> >>");}
 if(active==="encrypted"){objects[0]="<< /Type /Catalog /Pages 2 0 R >>";objects.push(`<< /Filter /Standard /V 1 /R 2 /Length 40 /O <${"00".repeat(32)}> /U <${"00".repeat(32)}> /P -4 >>`);}
 if(scanned)objects.push("<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /ASCIIHexDecode /Length 25 >>\nstream\nff000000ff000000ffffff00>\nendstream");
 let value="%PDF-1.7\n",offsets=[0];for(const [index,object] of objects.entries()){offsets.push(Buffer.byteLength(value));value+=`${index+1} 0 obj\n${object}\nendobj\n`;}
 const xref=Buffer.byteLength(value);value+=`xref\n0 ${offsets.length}\n0000000000 65535 f \n`+offsets.slice(1).map(offset=>`${String(offset).padStart(10,"0")} 00000 n \n`).join("")+`trailer\n<< /Size ${offsets.length} /Root 1 0 R ${active==="encrypted"?"/Encrypt 6 0 R /ID [<00000000000000000000000000000000><00000000000000000000000000000000>]":""} >>\nstartxref\n${xref}\n%%EOF\n`;return new Uint8Array(Buffer.from(value));
}
export async function docx(kind="normal"){
 const zip=new ZipFile();const files:Record<string,string>={
 "[Content_Types].xml":'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
 "_rels/.rels":'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
 "word/document.xml":'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>onePix document source</w:t></w:r></w:p></w:body></w:document>'};
 if(kind==="external")files["word/_rels/document.xml.rels"]='<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://invalid.example/secret" TargetMode="Ext&#101;rnal"/></Relationships>';
 if(kind==="doctype")files["word/document.xml"]='<!DOCTYPE x [<!ENTITY leak SYSTEM "file:///etc/passwd">]>'+files["word/document.xml"];
 if(kind==="bomb")files["word/large.xml"]="x".repeat(2*1024*1024);
 for(const [name,value] of Object.entries(files))zip.addBuffer(Buffer.from(value),name);
 const chunks:Buffer[]=[];const complete=new Promise<Uint8Array<ArrayBuffer>>((resolve,reject)=>{zip.outputStream.on("data",chunk=>chunks.push(chunk));zip.outputStream.once("error",reject);zip.outputStream.once("end",()=>resolve(new Uint8Array(Buffer.concat(chunks))));});zip.end();return complete;
}
