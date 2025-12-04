pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract FHEOpenSourceDAOFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosed();
    error BatchNotClosed();
    error InvalidParameter();
    error ReplayAttempt();
    error StateMismatch();
    error DecryptionFailed();

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    bool public currentBatchOpen;

    struct FundingProposal {
        euint32 amount; // Encrypted funding amount requested
        euint32 voteCount; // Encrypted vote count
        ebool isApproved; // Encrypted approval status
    }
    mapping(uint256 => FundingProposal) public proposals; // batchId -> proposal
    mapping(uint256 => euint32) public totalFundsCommitted; // batchId -> total encrypted funds committed

    event OwnershipTransferred(address indexed oldOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event PauseToggled(bool paused);
    event CooldownSecondsSet(uint256 oldCooldown, uint256 newCooldown);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event ProposalSubmitted(uint256 indexed batchId, address indexed provider);
    event FundsCommitted(uint256 indexed batchId, address indexed funder);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint32 amount, uint32 voteCount, bool isApproved, uint32 totalCommitted);

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier respectCooldown(address caller, mapping(address => uint256) storage timer) {
        if (block.timestamp < timer[caller] + cooldownSeconds) {
            revert CooldownActive();
        }
        timer[caller] = block.timestamp;
        _;
    }

    constructor() {
        owner = msg.sender;
        providers[owner] = true; // Owner is also a provider by default
        cooldownSeconds = 60; // Default cooldown
        currentBatchId = 1; // Start with batch 1
        currentBatchOpen = false; // Batch 1 is not open by default
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address oldOwner = owner;
        owner = newOwner;
        providers[newOwner] = true; // New owner becomes a provider
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        providers[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        if (provider == owner) revert InvalidParameter(); // Owner cannot be removed as provider
        providers[provider] = false;
        emit ProviderRemoved(provider);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseToggled(_paused);
    }

    function setCooldownSeconds(uint256 _cooldownSeconds) external onlyOwner {
        if (_cooldownSeconds == 0) revert InvalidParameter();
        uint256 oldCooldown = cooldownSeconds;
        cooldownSeconds = _cooldownSeconds;
        emit CooldownSecondsSet(oldCooldown, _cooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        if (currentBatchOpen) revert BatchNotClosed(); // Must close current batch first
        currentBatchOpen = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() external onlyOwner whenNotPaused {
        if (!currentBatchOpen) revert BatchClosed();
        currentBatchOpen = false;
        emit BatchClosed(currentBatchId);
        // Next batch will be currentBatchId + 1
    }

    function submitProposal(euint32 _amount) external onlyProvider whenNotPaused respectCooldown(msg.sender, lastSubmissionTime) {
        if (!currentBatchOpen) revert BatchClosed();
        _initIfNeeded(_amount);

        proposals[currentBatchId].amount = _amount;
        proposals[currentBatchId].voteCount = FHE.asEuint32(0); // Initialize vote count to 0
        proposals[currentBatchId].isApproved = FHE.asEbool(false); // Initialize as not approved

        emit ProposalSubmitted(currentBatchId, msg.sender);
    }

    function commitFunds(euint32 _amount) external whenNotPaused respectCooldown(msg.sender, lastDecryptionRequestTime) {
        if (!currentBatchOpen) revert BatchClosed();
        _initIfNeeded(_amount);
        _initIfNeeded(totalFundsCommitted[currentBatchId]);

        totalFundsCommitted[currentBatchId] = totalFundsCommitted[currentBatchId].add(_amount);
        emit FundsCommitted(currentBatchId, msg.sender);
    }

    function voteOnProposal(ebool _vote) external onlyProvider whenNotPaused respectCooldown(msg.sender, lastSubmissionTime) {
        if (!currentBatchOpen) revert BatchClosed();
        _initIfNeeded(_vote);
        _initIfNeeded(proposals[currentBatchId].voteCount);
        _initIfNeeded(proposals[currentBatchId].isApproved);

        // Add 1 to vote count if vote is true
        euint32 one = FHE.asEuint32(1);
        ebool voteCondition = _vote; // ebool(_vote) is redundant, _vote is already ebool
        proposals[currentBatchId].voteCount = proposals[currentBatchId].voteCount.add(one.mul(voteCondition.toEuint32()));

        // Update approval status (if vote is true, set to true)
        proposals[currentBatchId].isApproved = proposals[currentBatchId].isApproved.or(_vote);
    }

    function requestBatchDecryption() external onlyOwner whenNotPaused respectCooldown(msg.sender, lastDecryptionRequestTime) {
        if (currentBatchOpen) revert BatchNotClosed(); // Batch must be closed for decryption

        uint256 batchIdToDecrypt = currentBatchId;
        // Prepare ciphertexts in a fixed order
        bytes32[] memory cts = new bytes32[](4);
        cts[0] = FHE.toBytes32(proposals[batchIdToDecrypt].amount);
        cts[1] = FHE.toBytes32(proposals[batchIdToDecrypt].voteCount);
        cts[2] = FHE.toBytes32(proposals[batchIdToDecrypt].isApproved);
        cts[3] = FHE.toBytes32(totalFundsCommitted[batchIdToDecrypt]);

        bytes32 stateHash = _hashCiphertexts(cts);

        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchIdToDecrypt, stateHash: stateHash, processed: false });
        emit DecryptionRequested(requestId, batchIdToDecrypt);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();

        // Rebuild ciphertexts from current contract storage in the exact same order
        // as in requestBatchDecryption
        bytes32[] memory cts = new bytes32[](4);
        uint256 batchId = decryptionContexts[requestId].batchId;
        cts[0] = FHE.toBytes32(proposals[batchId].amount);
        cts[1] = FHE.toBytes32(proposals[batchId].voteCount);
        cts[2] = FHE.toBytes32(proposals[batchId].isApproved);
        cts[3] = FHE.toBytes32(totalFundsCommitted[batchId]);

        // Re-calculate state hash for verification
        bytes32 currentHash = _hashCiphertexts(cts);
        if (currentHash != decryptionContexts[requestId].stateHash) {
            revert StateMismatch();
        }

        // Verify proof
        if (!FHE.checkSignatures(requestId, cleartexts, proof)) {
            revert DecryptionFailed();
        }

        // Decode cleartexts in the same order
        // Each value is 32 bytes, so 4 values = 128 bytes
        if (cleartexts.length != 128) revert DecryptionFailed();
        uint32 amount = abi.decode(cleartexts[0:32], (uint32));
        uint32 voteCount = abi.decode(cleartexts[32:64], (uint32));
        bool isApproved = abi.decode(cleartexts[64:96], (bool));
        uint32 totalCommitted = abi.decode(cleartexts[96:128], (uint32));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, amount, voteCount, isApproved, totalCommitted);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 val) internal {
        if (!FHE.isInitialized(val)) FHE.asEuint32(0); // Initialize if not already
    }

    function _requireInitialized(euint32 val) internal view {
        if (!FHE.isInitialized(val)) revert InvalidParameter();
    }
}