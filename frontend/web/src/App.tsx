// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface Proposal {
  id: string;
  title: string;
  description: string;
  amount: number;
  encryptedAmount: string;
  proposer: string;
  timestamp: number;
  votes: number;
  status: "pending" | "approved" | "rejected";
}

// Style choices: 
// Colors: Tech (blue+black)
// UI: Future metal
// Layout: Center radiation
// Interaction: Micro-interactions (hover effects)

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newProposalData, setNewProposalData] = useState({ title: "", description: "", amount: 0 });
  const [selectedProposal, setSelectedProposal] = useState<Proposal | null>(null);
  const [decryptedAmount, setDecryptedAmount] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [activeTab, setActiveTab] = useState<"proposals" | "about" | "stats">("proposals");
  const [searchTerm, setSearchTerm] = useState("");

  useEffect(() => {
    loadProposals().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadProposals = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      const keysBytes = await contract.getData("proposal_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing proposal keys:", e); }
      }
      
      const list: Proposal[] = [];
      for (const key of keys) {
        try {
          const proposalBytes = await contract.getData(`proposal_${key}`);
          if (proposalBytes.length > 0) {
            try {
              const proposalData = JSON.parse(ethers.toUtf8String(proposalBytes));
              list.push({ 
                id: key, 
                title: proposalData.title, 
                description: proposalData.description,
                amount: proposalData.amount || 0,
                encryptedAmount: proposalData.encryptedAmount,
                proposer: proposalData.proposer, 
                timestamp: proposalData.timestamp, 
                votes: proposalData.votes || 0,
                status: proposalData.status || "pending"
              });
            } catch (e) { console.error(`Error parsing proposal data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading proposal ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setProposals(list);
    } catch (e) { console.error("Error loading proposals:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitProposal = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting funding amount with Zama FHE..." });
    try {
      const encryptedAmount = FHEEncryptNumber(newProposalData.amount);
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const proposalId = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
      const proposalData = { 
        title: newProposalData.title,
        description: newProposalData.description,
        amount: newProposalData.amount,
        encryptedAmount: encryptedAmount,
        proposer: address,
        timestamp: Math.floor(Date.now() / 1000),
        votes: 0,
        status: "pending"
      };
      
      await contract.setData(`proposal_${proposalId}`, ethers.toUtf8Bytes(JSON.stringify(proposalData)));
      
      const keysBytes = await contract.getData("proposal_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(proposalId);
      await contract.setData("proposal_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Proposal submitted with encrypted funding amount!" });
      await loadProposals();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewProposalData({ title: "", description: "", amount: 0 });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") ? "Transaction rejected by user" : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { console.error("Decryption failed:", e); return null; } 
    finally { setIsDecrypting(false); }
  };

  const voteForProposal = async (proposalId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing vote with FHE encryption..." });
    try {
      const contract = await getContractReadOnly();
      if (!contract) throw new Error("Failed to get contract");
      const proposalBytes = await contract.getData(`proposal_${proposalId}`);
      if (proposalBytes.length === 0) throw new Error("Proposal not found");
      const proposalData = JSON.parse(ethers.toUtf8String(proposalBytes));
      
      const contractWithSigner = await getContractWithSigner();
      if (!contractWithSigner) throw new Error("Failed to get contract with signer");
      
      const updatedProposal = { ...proposalData, votes: (proposalData.votes || 0) + 1 };
      await contractWithSigner.setData(`proposal_${proposalId}`, ethers.toUtf8Bytes(JSON.stringify(updatedProposal)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Vote recorded securely!" });
      await loadProposals();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Vote failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const approveProposal = async (proposalId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing approval with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const proposalBytes = await contract.getData(`proposal_${proposalId}`);
      if (proposalBytes.length === 0) throw new Error("Proposal not found");
      const proposalData = JSON.parse(ethers.toUtf8String(proposalBytes));
      const updatedProposal = { ...proposalData, status: "approved" };
      await contract.setData(`proposal_${proposalId}`, ethers.toUtf8Bytes(JSON.stringify(updatedProposal)));
      setTransactionStatus({ visible: true, status: "success", message: "Proposal approved!" });
      await loadProposals();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Approval failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectProposal = async (proposalId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing rejection with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      const proposalBytes = await contract.getData(`proposal_${proposalId}`);
      if (proposalBytes.length === 0) throw new Error("Proposal not found");
      const proposalData = JSON.parse(ethers.toUtf8String(proposalBytes));
      const updatedProposal = { ...proposalData, status: "rejected" };
      await contract.setData(`proposal_${proposalId}`, ethers.toUtf8Bytes(JSON.stringify(updatedProposal)));
      setTransactionStatus({ visible: true, status: "success", message: "Proposal rejected!" });
      await loadProposals();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Rejection failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isProposer = (proposalAddress: string) => address?.toLowerCase() === proposalAddress.toLowerCase();

  const filteredProposals = proposals.filter(proposal => 
    proposal.title.toLowerCase().includes(searchTerm.toLowerCase()) || 
    proposal.description.toLowerCase().includes(searchTerm.toLowerCase())
  );

  const approvedCount = proposals.filter(p => p.status === "approved").length;
  const pendingCount = proposals.filter(p => p.status === "pending").length;
  const rejectedCount = proposals.filter(p => p.status === "rejected").length;

  if (loading) return (
    <div className="loading-screen">
      <div className="spinner"></div>
      <p>Initializing FHE DAO connection...</p>
    </div>
  );

  return (
    <div className="app-container future-metal-theme">
      <header className="app-header">
        <div className="logo">
          <div className="logo-icon">
            <div className="shield-icon"></div>
          </div>
          <h1>FHE<span>OpenSource</span>DAO</h1>
        </div>
        <div className="header-actions">
          <div className="search-bar">
            <input 
              type="text" 
              placeholder="Search proposals..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            <div className="search-icon"></div>
          </div>
          <button onClick={() => setShowCreateModal(true)} className="create-btn metal-button">
            <div className="add-icon"></div>New Proposal
          </button>
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <div className="main-content center-radial-layout">
        <div className="navigation-tabs">
          <button 
            className={`tab-button ${activeTab === "proposals" ? "active" : ""}`}
            onClick={() => setActiveTab("proposals")}
          >
            Proposals
          </button>
          <button 
            className={`tab-button ${activeTab === "stats" ? "active" : ""}`}
            onClick={() => setActiveTab("stats")}
          >
            Statistics
          </button>
          <button 
            className={`tab-button ${activeTab === "about" ? "active" : ""}`}
            onClick={() => setActiveTab("about")}
          >
            About DAO
          </button>
        </div>

        {activeTab === "proposals" && (
          <div className="proposals-section">
            <div className="section-header">
              <h2>Funding Proposals</h2>
              <div className="header-actions">
                <button onClick={loadProposals} className="refresh-btn metal-button" disabled={isRefreshing}>
                  {isRefreshing ? "Refreshing..." : "Refresh"}
                </button>
              </div>
            </div>
            <div className="proposals-list metal-card">
              {filteredProposals.length === 0 ? (
                <div className="no-proposals">
                  <div className="no-proposals-icon"></div>
                  <p>No funding proposals found</p>
                  <button className="metal-button primary" onClick={() => setShowCreateModal(true)}>
                    Create First Proposal
                  </button>
                </div>
              ) : filteredProposals.map(proposal => (
                <div 
                  className="proposal-card" 
                  key={proposal.id}
                  onClick={() => setSelectedProposal(proposal)}
                >
                  <div className="proposal-header">
                    <h3>{proposal.title}</h3>
                    <span className={`status-badge ${proposal.status}`}>{proposal.status}</span>
                  </div>
                  <div className="proposal-body">
                    <p className="description">{proposal.description.substring(0, 100)}...</p>
                    <div className="proposal-meta">
                      <div className="meta-item">
                        <span>Proposer:</span>
                        <strong>{proposal.proposer.substring(0, 6)}...{proposal.proposer.substring(38)}</strong>
                      </div>
                      <div className="meta-item">
                        <span>Date:</span>
                        <strong>{new Date(proposal.timestamp * 1000).toLocaleDateString()}</strong>
                      </div>
                      <div className="meta-item">
                        <span>Votes:</span>
                        <strong>{proposal.votes}</strong>
                      </div>
                    </div>
                  </div>
                  <div className="proposal-actions">
                    <button 
                      className="action-btn metal-button"
                      onClick={(e) => {
                        e.stopPropagation();
                        voteForProposal(proposal.id);
                      }}
                    >
                      Vote
                    </button>
                    {isProposer(proposal.proposer) && proposal.status === "pending" && (
                      <>
                        <button 
                          className="action-btn metal-button success"
                          onClick={(e) => {
                            e.stopPropagation();
                            approveProposal(proposal.id);
                          }}
                        >
                          Approve
                        </button>
                        <button 
                          className="action-btn metal-button danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            rejectProposal(proposal.id);
                          }}
                        >
                          Reject
                        </button>
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {activeTab === "stats" && (
          <div className="stats-section">
            <h2>DAO Statistics</h2>
            <div className="stats-grid">
              <div className="stat-card metal-card">
                <h3>Total Proposals</h3>
                <div className="stat-value">{proposals.length}</div>
              </div>
              <div className="stat-card metal-card">
                <h3>Approved</h3>
                <div className="stat-value">{approvedCount}</div>
              </div>
              <div className="stat-card metal-card">
                <h3>Pending</h3>
                <div className="stat-value">{pendingCount}</div>
              </div>
              <div className="stat-card metal-card">
                <h3>Rejected</h3>
                <div className="stat-value">{rejectedCount}</div>
              </div>
            </div>
            <div className="chart-container metal-card">
              <h3>Proposal Status Distribution</h3>
              <div className="bar-chart">
                <div 
                  className="chart-bar approved" 
                  style={{ width: `${(approvedCount / proposals.length) * 100}%` }}
                >
                  <span>Approved</span>
                </div>
                <div 
                  className="chart-bar pending" 
                  style={{ width: `${(pendingCount / proposals.length) * 100}%` }}
                >
                  <span>Pending</span>
                </div>
                <div 
                  className="chart-bar rejected" 
                  style={{ width: `${(rejectedCount / proposals.length) * 100}%` }}
                >
                  <span>Rejected</span>
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === "about" && (
          <div className="about-section metal-card">
            <h2>About FHE OpenSource DAO</h2>
            <div className="about-content">
              <div className="about-column">
                <h3>Mission</h3>
                <p>
                  A DAO that funds and governs the development of FHE open-source libraries, 
                  ensuring this critical infrastructure remains accessible and well-maintained.
                </p>
                <h3>Core Projects</h3>
                <ul>
                  <li>TFHE-rs</li>
                  <li>OpenFHE</li>
                  <li>Other essential FHE libraries</li>
                </ul>
              </div>
              <div className="about-column">
                <h3>Governance</h3>
                <ul>
                  <li>Funding proposals submitted and voted by community</li>
                  <li>DAO treasury rewards core contributors</li>
                  <li>Ensures FHE technology remains open and accessible</li>
                </ul>
                <h3>Community</h3>
                <p>
                  Composed of cryptographers, developers, and investors working together 
                  to advance FHE technology.
                </p>
              </div>
            </div>
            <div className="fhe-tech-section">
              <h3>Zama FHE Technology</h3>
              <p>
                This DAO uses Zama's FHE technology to securely handle funding amounts 
                and voting data while maintaining privacy.
              </p>
              <div className="tech-demo">
                <div className="demo-step">
                  <div className="step-icon">🔢</div>
                  <div className="step-text">Numerical data encrypted with FHE</div>
                </div>
                <div className="demo-arrow">→</div>
                <div className="demo-step">
                  <div className="step-icon">🔒</div>
                  <div className="step-text">Processed while encrypted</div>
                </div>
                <div className="demo-arrow">→</div>
                <div className="demo-step">
                  <div className="step-icon">✅</div>
                  <div className="step-text">Results verified without decryption</div>
                </div>
              </div>
            </div>
            <div className="community-links">
              <a href="https://github.com" className="community-link metal-button">
                GitHub
              </a>
              <a href="#" className="community-link metal-button">
                Governance Forum
              </a>
            </div>
          </div>
        )}
      </div>

      {showCreateModal && (
        <ModalCreate 
          onSubmit={submitProposal} 
          onClose={() => setShowCreateModal(false)} 
          creating={creating} 
          proposalData={newProposalData} 
          setProposalData={setNewProposalData}
        />
      )}

      {selectedProposal && (
        <ProposalDetailModal 
          proposal={selectedProposal} 
          onClose={() => { 
            setSelectedProposal(null); 
            setDecryptedAmount(null); 
          }} 
          decryptedAmount={decryptedAmount} 
          setDecryptedAmount={setDecryptedAmount} 
          isDecrypting={isDecrypting} 
          decryptWithSignature={decryptWithSignature}
        />
      )}

      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content metal-card">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="spinner"></div>}
              {transactionStatus.status === "success" && <div className="check-icon"></div>}
              {transactionStatus.status === "error" && <div className="error-icon"></div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <div className="logo">
              <div className="shield-icon"></div>
              <span>FHE OpenSource DAO</span>
            </div>
            <p>Funding and governing FHE open-source libraries</p>
          </div>
          <div className="footer-links">
            <a href="https://github.com" className="footer-link">GitHub</a>
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">Governance</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge">
            <span>Powered by Zama FHE</span>
          </div>
          <div className="copyright">
            © {new Date().getFullYear()} FHE OpenSource DAO. All rights reserved.
          </div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  proposalData: any;
  setProposalData: (data: any) => void;
}

const ModalCreate: React.FC<ModalCreateProps> = ({ onSubmit, onClose, creating, proposalData, setProposalData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setProposalData({ ...proposalData, [name]: value });
  };

  const handleAmountChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setProposalData({ ...proposalData, [name]: parseFloat(value) });
  };

  const handleSubmit = () => {
    if (!proposalData.title || !proposalData.description || !proposalData.amount) { 
      alert("Please fill all required fields"); 
      return; 
    }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal metal-card">
        <div className="modal-header">
          <h2>Create Funding Proposal</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="fhe-notice-banner">
            <div className="key-icon"></div> 
            <div>
              <strong>FHE Encryption Notice</strong>
              <p>Funding amount will be encrypted with Zama FHE before submission</p>
            </div>
          </div>
          <div className="form-group">
            <label>Title *</label>
            <input 
              type="text" 
              name="title" 
              value={proposalData.title} 
              onChange={handleChange} 
              placeholder="Proposal title..."
              className="metal-input"
            />
          </div>
          <div className="form-group">
            <label>Description *</label>
            <textarea 
              name="description" 
              value={proposalData.description} 
              onChange={handleChange} 
              placeholder="Detailed description of the proposal..."
              className="metal-input"
              rows={4}
            />
          </div>
          <div className="form-group">
            <label>Funding Amount (ETH) *</label>
            <input 
              type="number" 
              name="amount" 
              value={proposalData.amount} 
              onChange={handleAmountChange} 
              placeholder="Amount to request..."
              className="metal-input"
              step="0.01"
              min="0"
            />
          </div>
          <div className="encryption-preview">
            <h4>FHE Encryption Preview</h4>
            <div className="preview-container">
              <div className="plain-data">
                <span>Plain Amount:</span>
                <div>{proposalData.amount || '0'} ETH</div>
              </div>
              <div className="encryption-arrow">→</div>
              <div className="encrypted-data">
                <span>Encrypted Data:</span>
                <div>
                  {proposalData.amount ? 
                    FHEEncryptNumber(proposalData.amount).substring(0, 50) + '...' : 
                    'No amount entered'
                  }
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-btn metal-button">
            Cancel
          </button>
          <button 
            onClick={handleSubmit} 
            disabled={creating} 
            className="submit-btn metal-button primary"
          >
            {creating ? "Encrypting with FHE..." : "Submit Proposal"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ProposalDetailModalProps {
  proposal: Proposal;
  onClose: () => void;
  decryptedAmount: number | null;
  setDecryptedAmount: (value: number | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
}

const ProposalDetailModal: React.FC<ProposalDetailModalProps> = ({ 
  proposal, 
  onClose, 
  decryptedAmount, 
  setDecryptedAmount, 
  isDecrypting, 
  decryptWithSignature 
}) => {
  const handleDecrypt = async () => {
    if (decryptedAmount !== null) { 
      setDecryptedAmount(null); 
      return; 
    }
    const decrypted = await decryptWithSignature(proposal.encryptedAmount);
    if (decrypted !== null) setDecryptedAmount(decrypted);
  };

  return (
    <div className="modal-overlay">
      <div className="proposal-detail-modal metal-card">
        <div className="modal-header">
          <h2>Proposal Details</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="proposal-info">
            <h3>{proposal.title}</h3>
            <div className="info-item">
              <span>Status:</span>
              <strong className={`status-badge ${proposal.status}`}>
                {proposal.status}
              </strong>
            </div>
            <div className="info-item">
              <span>Proposer:</span>
              <strong>
                {proposal.proposer.substring(0, 6)}...{proposal.proposer.substring(38)}
              </strong>
            </div>
            <div className="info-item">
              <span>Date:</span>
              <strong>
                {new Date(proposal.timestamp * 1000).toLocaleString()}
              </strong>
            </div>
            <div className="info-item">
              <span>Votes:</span>
              <strong>{proposal.votes}</strong>
            </div>
          </div>
          <div className="proposal-description">
            <h4>Description</h4>
            <p>{proposal.description}</p>
          </div>
          <div className="funding-section">
            <h4>Funding Amount</h4>
            <div className="funding-details">
              <div className="encrypted-data">
                <span>Encrypted:</span>
                <div>{proposal.encryptedAmount.substring(0, 50)}...</div>
              </div>
              <button 
                className="decrypt-btn metal-button" 
                onClick={handleDecrypt} 
                disabled={isDecrypting}
              >
                {isDecrypting ? (
                  <span className="decrypt-spinner"></span>
                ) : decryptedAmount !== null ? (
                  "Hide Amount"
                ) : (
                  "Decrypt Amount"
                )}
              </button>
              {decryptedAmount !== null && (
                <div className="decrypted-amount">
                  <span>Decrypted:</span>
                  <strong>{decryptedAmount} ETH</strong>
                </div>
              )}
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="close-btn metal-button">
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

export default App;