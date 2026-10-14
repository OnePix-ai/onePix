// Test-only Windows process containment. Build with the existing Framework64 csc.
// The original target is atomically Job-assigned at suspended creation; no breakaway is enabled.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32.SafeHandles;
public static class WindowsJobExecutor {
  [StructLayout(LayoutKind.Sequential)] struct SA { public int size; public IntPtr descriptor; public int inherit; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct SI { public int cb; public string reserved, desktop, title; public int x,y,xsize,ysize,xchars,ychars,fill,flags; public short show, reserved2; public IntPtr reservedBytes, input, output, error; }
  [StructLayout(LayoutKind.Sequential)] struct SX { public SI si; public IntPtr attributes; }
  [StructLayout(LayoutKind.Sequential)] struct PI { public IntPtr process, thread; public uint pid, tid; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long processTime,jobTime; public uint flags; public UIntPtr min,max; public uint active; public UIntPtr affinity; public uint priority,scheduling; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong readOps,writeOps,otherOps,readBytes,writeBytes,otherBytes; }
  [StructLayout(LayoutKind.Sequential)] struct LIMIT { public BASIC basic; public IO io; public UIntPtr processMemory,jobMemory,peakProcess,peakJob; }
  [StructLayout(LayoutKind.Sequential)] struct ACCOUNT { public long user,kernel,periodUser,periodKernel; public uint faults,total,active,terminated; }
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr security,string name);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,ref LIMIT limits,uint bytes);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int info,out ACCOUNT value,uint bytes,IntPtr returned);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out int result);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SA security,uint size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string path,uint access,uint share,ref SA security,uint creation,uint flags,IntPtr template);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
  [DllImport("kernel32.dll",SetLastError=true,CharSet=CharSet.Unicode)] static extern bool CreateProcess(string app,StringBuilder command,IntPtr processSecurity,IntPtr threadSecurity,bool inherit,uint flags,IntPtr environment,string cwd,ref SX start,out PI process);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint milliseconds);
  [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
  static void Check(bool ok,string operation) { if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error(),operation); }
  static string Quote(string value) { var result=new StringBuilder("\""); int slashes=0; foreach(char c in value) { if(c=='\\'){slashes++;continue;} if(c=='\"'){result.Append('\\',slashes*2+1).Append(c);slashes=0;continue;} result.Append('\\',slashes).Append(c);slashes=0; } return result.Append('\\',slashes*2).Append('"').ToString(); }
  sealed class Pipe {
    public volatile bool eof,closed; public string error; public Thread thread;
    public Pipe(IntPtr handle,Stream destination) { thread=new Thread(()=> { try { using(var source=new FileStream(new SafeFileHandle(handle,true),FileAccess.Read,4096,false)) { var buffer=new byte[4096]; int count; while((count=source.Read(buffer,0,buffer.Length))>0){destination.Write(buffer,0,count);destination.Flush();} eof=true; } } catch(Exception e){error=e.ToString();} finally{closed=true;} });thread.IsBackground=true;thread.Start(); }
    public object Facts(){return new {eof=eof,close=closed,error=error};}
  }
  static void Save(string path,object value){using(var file=new FileStream(path,FileMode.CreateNew,FileAccess.Write,FileShare.Read)){var bytes=Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(value)+"\n");file.Write(bytes,0,bytes.Length);file.Flush(true);}}
  public static int Main(string[] argv) {
    IntPtr job=IntPtr.Zero,attributes=IntPtr.Zero,handles=IntPtr.Zero,jobAttribute=IntPtr.Zero,outRead=IntPtr.Zero,outWrite=IntPtr.Zero,errRead=IntPtr.Zero,errWrite=IntPtr.Zero,input=IntPtr.Zero; PI child=new PI(); Pipe stdout=null,stderr=null;
    bool assigned=false,resumed=false,zero=false,terminated=false,rootExit=false; uint exitCode=259; string failure=null,receipt=null; var signals=new List<object>(); var timer=Stopwatch.StartNew(); long work=0,cleanup=0; bool expired=false; object survivorAfterOriginalExit=null;
    try {
      if(argv.Length!=1)throw new ArgumentException("one exact configuration path required");
      var config=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(argv[0]));
      receipt=(string)config["receipt"];work=Convert.ToInt64(config["work_ms"]);cleanup=Convert.ToInt64(config["cleanup_ms"]);
      if(work<1||work>600000||cleanup<1||cleanup>8000)throw new ArgumentException("deadline outside bound");
      string command=(string)config["command"],cwd=(string)config["cwd"]; if(!Path.IsPathRooted(command)||!Path.IsPathRooted(cwd)||!Path.IsPathRooted(receipt))throw new ArgumentException("absolute paths required");
      var line=new StringBuilder(Quote(command)); foreach(object arg in (System.Collections.IEnumerable)config["args"])line.Append(' ').Append(Quote((string)arg));
      job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero,"CreateJobObject"); var limits=new LIMIT();limits.basic.flags=0x2000;Check(SetInformationJobObject(job,9,ref limits,(uint)Marshal.SizeOf(typeof(LIMIT))),"KILL_ON_JOB_CLOSE");
      var sa=new SA {size=Marshal.SizeOf(typeof(SA)),inherit=1};Check(CreatePipe(out outRead,out outWrite,ref sa,0),"stdout pipe");Check(SetHandleInformation(outRead,1,0),"stdout reader noninherit");Check(CreatePipe(out errRead,out errWrite,ref sa,0),"stderr pipe");Check(SetHandleInformation(errRead,1,0),"stderr reader noninherit");
      input=CreateFile("NUL",0x80000000,3,ref sa,3,0,IntPtr.Zero);Check(input!=new IntPtr(-1),"NUL input");
      IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);attributes=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(attributes,2,0,ref size),"attribute list");handles=Marshal.AllocHGlobal(IntPtr.Size*3);Marshal.WriteIntPtr(handles,0,input);Marshal.WriteIntPtr(handles,IntPtr.Size,outWrite);Marshal.WriteIntPtr(handles,IntPtr.Size*2,errWrite);Check(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero),"exact inherited handles");
      // Windows 10/Server 2016+: creation is atomic with Job assignment, so killing
      // this executor between CreateProcess and ResumeThread cannot orphan even
      // an unresumed original. No fallback to a create-then-assign race.
      jobAttribute=Marshal.AllocHGlobal(IntPtr.Size);Marshal.WriteIntPtr(jobAttribute,job);Check(UpdateProcThreadAttribute(attributes,0,new IntPtr(0x2000d),jobAttribute,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero),"atomic original Job list");
      var start=new SX {attributes=attributes,si=new SI {cb=Marshal.SizeOf(typeof(SX)),flags=0x100,input=input,output=outWrite,error=errWrite}};
      Check(CreateProcess(command,line,IntPtr.Zero,IntPtr.Zero,true,0x00080004|0x08000000,IntPtr.Zero,cwd,ref start,out child),"suspended original creation");
      int member;Check(IsProcessInJob(child.process,job,out member),"verify atomically assigned original");Check(member!=0,"original Job membership");assigned=true;
      stdout=new Pipe(outRead,Console.OpenStandardOutput());outRead=IntPtr.Zero;stderr=new Pipe(errRead,Console.OpenStandardError());errRead=IntPtr.Zero;
      Check(ResumeThread(child.thread)!=0xffffffff,"resume assigned original");resumed=true;
      CloseHandle(outWrite);outWrite=IntPtr.Zero;CloseHandle(errWrite);errWrite=IntPtr.Zero;CloseHandle(input);input=IntPtr.Zero;
      var stop=Task.Run(()=>Console.ReadLine());
      while(true) {
        uint wait=WaitForSingleObject(child.process,0); if(wait==0){rootExit=true;Check(GetExitCodeProcess(child.process,out exitCode),"original exit code");}else if(wait!=258)throw new Win32Exception(Marshal.GetLastWin32Error(),"original wait");
        ACCOUNT accounting;Check(QueryInformationJobObject(job,1,out accounting,(uint)Marshal.SizeOf(typeof(ACCOUNT)),IntPtr.Zero),"owned Job accounting");zero=accounting.active==0;
        // Snapshot the original process handle and owned Job in the same loop,
        // before cancellation. PID absence and IPC disconnect are not exit proof.
        if(survivorAfterOriginalExit==null&&rootExit&&!terminated&&accounting.active>0)survivorAfterOriginalExit=new {elapsed_ms=timer.ElapsedMilliseconds,original_exit_code=exitCode,active_processes=accounting.active,stdout=stdout.Facts(),stderr=stderr.Facts()};
        if(zero&&rootExit&&stdout.closed&&stderr.closed)break;
        if(!terminated&&(timer.ElapsedMilliseconds>=work||stop.IsCompleted)) { var beforeTermination=new {elapsed_ms=timer.ElapsedMilliseconds,original_exit_observed=rootExit,original_exit_code=rootExit?(uint?)exitCode:null,active_processes=accounting.active,stdout=stdout.Facts(),stderr=stderr.Facts()}; expired=true;terminated=true;bool sent=TerminateJobObject(job,124);signals.Add(new {elapsed_ms=timer.ElapsedMilliseconds,action="TerminateJobObject",sent=sent,before_termination=beforeTermination});Check(sent,"terminate original Job"); }
        if(timer.ElapsedMilliseconds>=work+cleanup)break;
        Thread.Sleep(10);
      }
    } catch(Exception error) { failure=error.ToString(); }
    finally {
      if(child.process!=IntPtr.Zero&&!assigned){bool sent=TerminateProcess(child.process,125);signals.Add(new {elapsed_ms=timer.ElapsedMilliseconds,action="terminate unassigned suspended original",sent=sent});}
      // This handle was never inherited. Closing it kills every surviving member,
      // but is recorded separately from accounting zero and pipe/Node close.
      if(job!=IntPtr.Zero){bool closed=CloseHandle(job);signals.Add(new {elapsed_ms=timer.ElapsedMilliseconds,action="close KILL_ON_JOB_CLOSE",sent=closed});}
      foreach(IntPtr handle in new[]{child.thread,child.process,outRead,outWrite,errRead,errWrite,input})if(handle!=IntPtr.Zero&&handle!=new IntPtr(-1))CloseHandle(handle);
      if(attributes!=IntPtr.Zero){DeleteProcThreadAttributeList(attributes);Marshal.FreeHGlobal(attributes);}if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(jobAttribute!=IntPtr.Zero)Marshal.FreeHGlobal(jobAttribute);
    }
    bool unknown=!assigned||!resumed||!zero||!rootExit||stdout==null||stderr==null||!stdout.closed||!stderr.closed||!stdout.eof||!stderr.eof;
    if(receipt!=null)Save(receipt,new {schema_version=1,target_pid=child.pid,assigned_before_resume=assigned&&resumed,atomic_job_assignment="PROC_THREAD_ATTRIBUTE_JOB_LIST",kill_on_job_close=true,breakaway=false,job_zero_observed=zero,original_exit_observed=rootExit,original_exit_code=rootExit?(uint?)exitCode:null,survivor_after_original_exit=survivorAfterOriginalExit,stdout=stdout==null?null:stdout.Facts(),stderr=stderr==null?null:stderr.Facts(),timed_out=expired,elapsed_ms=timer.ElapsedMilliseconds,unknown=unknown,error=failure,signals=signals});
    if(failure!=null)Console.Error.WriteLine(failure);
    return unknown||failure!=null||expired?1:(exitCode==0?0:1);
  }
}
